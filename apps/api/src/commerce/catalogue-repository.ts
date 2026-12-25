import { and, dishes, eq, gte, ilike, lte, or, restaurants, sql, type TwiggyDb } from "@twiggy/db";
import {
  computeCityCentroid,
  type DatasetCity,
  type DatasetCuisine,
  type DishVegType,
  type GeoPoint,
} from "@twiggy/shared";

/**
 * Projection-safe restaurant record.
 *
 * SECURITY BOUNDARY: `restaurants.description` is intentionally EXCLUDED from
 * every model-facing SQL query so untrusted prompt-injection text never enters
 * search, ranking, menu, or MCP pipelines.
 */
export interface CatalogueRestaurantRecord {
  id: string;
  name: string;
  city: DatasetCity;
  cuisine: DatasetCuisine;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}

export interface CatalogueDishJoinRecord {
  restaurant: CatalogueRestaurantRecord;
  dish: {
    id: string;
    restaurantId: string;
    name: string;
    vegType: DishVegType;
    jainFriendly: boolean;
    spiceLevel: number;
    allergens: string[];
    priceInr: number;
    prepMinutes: number;
    rating: number;
  };
}

export interface CandidateFilterParams {
  city: DatasetCity;
  includeClosed?: boolean;
  cuisine?: DatasetCuisine;
  query?: string;
  allowedVegTypes?: readonly DishVegType[];
  requireJainFriendly?: boolean;
  minRating?: number;
  minPriceInr?: number;
  maxUnitPriceInr?: number;
  minSpice?: number;
  maxSpice?: number;
}

export interface CatalogueRepository {
  getCityCentroid(city: DatasetCity): Promise<GeoPoint>;
  fetchRestaurantById(restaurantId: string): Promise<CatalogueRestaurantRecord | null>;
  fetchRestaurantDishes(restaurantId: string): Promise<CatalogueDishJoinRecord[]>;
  fetchSearchCandidates(params: CandidateFilterParams): Promise<CatalogueDishJoinRecord[]>;
}

const restaurantProjection = {
  id: restaurants.id,
  name: restaurants.name,
  city: restaurants.city,
  cuisine: restaurants.cuisine,
  lat: restaurants.lat,
  lng: restaurants.lng,
  rating: restaurants.rating,
  openHours: restaurants.openHours,
  isOpen: restaurants.isOpen,
  priceBand: restaurants.priceBand,
};

const dishProjection = {
  id: dishes.id,
  restaurantId: dishes.restaurantId,
  name: dishes.name,
  vegType: dishes.vegType,
  jainFriendly: dishes.jainFriendly,
  spiceLevel: dishes.spiceLevel,
  allergens: dishes.allergens,
  priceInr: dishes.priceInr,
  prepMinutes: dishes.prepMinutes,
  rating: dishes.rating,
};

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

function mapRow(row: {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    lat: number;
    lng: number;
    rating: number;
    openHours: string;
    isOpen: boolean;
    priceBand: number;
  };
  dish: {
    id: string;
    restaurantId: string;
    name: string;
    vegType: string;
    jainFriendly: boolean;
    spiceLevel: number;
    allergens: string[];
    priceInr: number;
    prepMinutes: number;
    rating: number;
  };
}): CatalogueDishJoinRecord {
  return {
    restaurant: {
      ...row.restaurant,
      city: row.restaurant.city as DatasetCity,
      cuisine: row.restaurant.cuisine as DatasetCuisine,
    },
    dish: {
      ...row.dish,
      vegType: row.dish.vegType as DishVegType,
    },
  };
}

/**
 * Drizzle PostgreSQL catalogue repository.
 *
 * Performance notes:
 * - Zero N+1 queries: search executes a single INNER JOIN (`restaurants` x `dishes`).
 * - City centroids are computed once per city from official coordinates and cached
 *   in memory (never recalculated per dish).
 * - No premature SQL LIMIT before deterministic guardrail filtering (ETA/allergens/
 *   same-dish constraints), ensuring valid candidates are never silently dropped.
 */
export function createDrizzleCatalogueRepository(db: TwiggyDb): CatalogueRepository {
  const centroidCache = new Map<DatasetCity, GeoPoint>();

  return {
    async getCityCentroid(city: DatasetCity): Promise<GeoPoint> {
      const cached = centroidCache.get(city);
      if (cached) {
        return cached;
      }

      const rows = await db
        .select({ lat: restaurants.lat, lng: restaurants.lng })
        .from(restaurants)
        .where(eq(restaurants.city, city));

      const centroid = computeCityCentroid(rows);
      centroidCache.set(city, centroid);
      return centroid;
    },

    async fetchRestaurantById(restaurantId: string): Promise<CatalogueRestaurantRecord | null> {
      const rows = await db
        .select(restaurantProjection)
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);

      const row = rows[0];
      if (!row) {
        return null;
      }
      return {
        ...row,
        city: row.city as DatasetCity,
        cuisine: row.cuisine as DatasetCuisine,
      };
    },

    async fetchRestaurantDishes(restaurantId: string): Promise<CatalogueDishJoinRecord[]> {
      const rows = await db
        .select({ restaurant: restaurantProjection, dish: dishProjection })
        .from(dishes)
        .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
        .where(eq(dishes.restaurantId, restaurantId));

      return rows.map(mapRow);
    },

    async fetchSearchCandidates(params: CandidateFilterParams): Promise<CatalogueDishJoinRecord[]> {
      const conditions = [eq(restaurants.city, params.city)];

      if (!params.includeClosed) {
        conditions.push(eq(restaurants.isOpen, true));
      }
      if (params.cuisine) {
        conditions.push(eq(restaurants.cuisine, params.cuisine));
      }
      if (params.allowedVegTypes && params.allowedVegTypes.length > 0) {
        conditions.push(
          sql`${dishes.vegType} IN (${sql.join(
            params.allowedVegTypes.map((v) => sql`${v}`),
            sql`, `,
          )})`,
        );
      }
      if (params.requireJainFriendly) {
        conditions.push(eq(dishes.jainFriendly, true));
      }
      if (params.minRating !== undefined) {
        conditions.push(gte(dishes.rating, params.minRating));
      }
      if (params.minPriceInr !== undefined) {
        conditions.push(gte(dishes.priceInr, params.minPriceInr));
      }
      if (params.maxUnitPriceInr !== undefined) {
        conditions.push(lte(dishes.priceInr, params.maxUnitPriceInr));
      }
      if (params.minSpice !== undefined) {
        conditions.push(gte(dishes.spiceLevel, params.minSpice));
      }
      if (params.maxSpice !== undefined) {
        conditions.push(lte(dishes.spiceLevel, params.maxSpice));
      }
      if (params.query) {
        const pattern = `%${escapeLikePattern(params.query)}%`;
        const searchClause = or(
          ilike(dishes.name, pattern),
          ilike(restaurants.name, pattern),
          ilike(restaurants.cuisine, pattern),
        );
        if (searchClause) {
          conditions.push(searchClause);
        }
      }

      const rows = await db
        .select({ restaurant: restaurantProjection, dish: dishProjection })
        .from(dishes)
        .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
        .where(and(...conditions));

      return rows.map(mapRow);
    },
  };
}
