import {
  ALLERGEN_SAFETY_DISCLAIMER,
  calculateDishEta,
  calculateTravelMinutes,
  combineAllergens,
  evaluateDishEligibility,
  haversineDistanceKm,
  intersectDiets,
  type CatalogueDishDto,
  type DishSearchQuery,
  type DishSearchResponse,
  type DishVegType,
  type EtaLocationSource,
  type GeoPoint,
  type MenuQuery,
  type NoMatchInfo,
  type RestaurantDetailResponse,
  type RestaurantMenuResponse,
  type RestaurantSearchQuery,
  type RestaurantSearchResponse,
  type RestaurantSummaryDto,
  type SafeAlternative,
  type SearchSortOption,
  type UserDiet,
  type UserProfile,
} from "@twiggy/shared";
import { type ProfileService } from "../auth/profile-service.js";
import { HttpError } from "../middleware/error-handler.js";
import { type CatalogueDishJoinRecord, type CatalogueRepository } from "./catalogue-repository.js";

const SAMPLE_DISHES_PER_RESTAURANT = 3;
const MAX_SAFE_ALTERNATIVES = 5;

const ALLOWED_SQL_VEG_TYPES: Readonly<Record<UserDiet, readonly DishVegType[]>> = {
  jain: ["veg"],
  veg: ["veg"],
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};

function normalizeSearchText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function getQueryMatchTier(
  item: CatalogueDishJoinRecord,
  normalizedQuery: string | undefined,
): number {
  if (!normalizedQuery) return 0;
  const dishName = normalizeSearchText(item.dish.name);
  const restName = normalizeSearchText(item.restaurant.name);
  const cuisine = normalizeSearchText(item.restaurant.cuisine);

  if (dishName === normalizedQuery || restName === normalizedQuery) return 0;
  if (dishName.startsWith(normalizedQuery) || restName.startsWith(normalizedQuery)) return 1;
  if (dishName.includes(normalizedQuery)) return 2;
  if (restName.includes(normalizedQuery)) return 3;
  if (cuisine.includes(normalizedQuery)) return 4;
  return 5;
}

function compareDishDtos(
  a: { dto: CatalogueDishDto; queryTier: number },
  b: { dto: CatalogueDishDto; queryTier: number },
  sortBy: SearchSortOption,
): number {
  if (sortBy === "price") {
    return (
      a.dto.priceInr - b.dto.priceInr ||
      a.dto.eta.etaMinutes - b.dto.eta.etaMinutes ||
      b.dto.rating - a.dto.rating ||
      a.dto.id.localeCompare(b.dto.id)
    );
  }
  if (sortBy === "rating") {
    return (
      b.dto.rating - a.dto.rating ||
      a.dto.eta.etaMinutes - b.dto.eta.etaMinutes ||
      a.dto.priceInr - b.dto.priceInr ||
      a.dto.id.localeCompare(b.dto.id)
    );
  }
  if (sortBy === "eta") {
    return (
      a.dto.eta.etaMinutes - b.dto.eta.etaMinutes ||
      b.dto.rating - a.dto.rating ||
      a.dto.priceInr - b.dto.priceInr ||
      a.dto.id.localeCompare(b.dto.id)
    );
  }
  // Transparent deterministic lexicographic relevance:
  // 1. Exact/prefix/substring match tier
  // 2. Within default profile budget
  // 3. Rating descending
  // 4. Faster estimated delivery
  // 5. Lower unit price
  // 6. Stable original dish ID
  const aAffordable = a.dto.budget.withinDefaultBudget ? 0 : 1;
  const bAffordable = b.dto.budget.withinDefaultBudget ? 0 : 1;
  return (
    a.queryTier - b.queryTier ||
    aAffordable - bAffordable ||
    b.dto.rating - a.dto.rating ||
    a.dto.eta.etaMinutes - b.dto.eta.etaMinutes ||
    a.dto.priceInr - b.dto.priceInr ||
    a.dto.id.localeCompare(b.dto.id)
  );
}

function compareRestaurantSummaries(
  a: { summary: RestaurantSummaryDto; bestQueryTier: number },
  b: { summary: RestaurantSummaryDto; bestQueryTier: number },
  sortBy: SearchSortOption,
): number {
  const aMinPrice = a.summary.minMatchingPriceInr ?? Number.MAX_SAFE_INTEGER;
  const bMinPrice = b.summary.minMatchingPriceInr ?? Number.MAX_SAFE_INTEGER;
  const aEta = a.summary.eta?.etaMinutes ?? Number.MAX_SAFE_INTEGER;
  const bEta = b.summary.eta?.etaMinutes ?? Number.MAX_SAFE_INTEGER;

  if (sortBy === "price") {
    return (
      aMinPrice - bMinPrice ||
      aEta - bEta ||
      b.summary.rating - a.summary.rating ||
      a.summary.id.localeCompare(b.summary.id)
    );
  }
  if (sortBy === "rating") {
    return (
      b.summary.rating - a.summary.rating ||
      aEta - bEta ||
      aMinPrice - bMinPrice ||
      a.summary.id.localeCompare(b.summary.id)
    );
  }
  if (sortBy === "eta") {
    return (
      aEta - bEta ||
      b.summary.rating - a.summary.rating ||
      aMinPrice - bMinPrice ||
      a.summary.id.localeCompare(b.summary.id)
    );
  }

  const aAffordable = a.summary.budgetStatus === "WITHIN_DEFAULT_BUDGET" ? 0 : 1;
  const bAffordable = b.summary.budgetStatus === "WITHIN_DEFAULT_BUDGET" ? 0 : 1;
  return (
    a.bestQueryTier - b.bestQueryTier ||
    aAffordable - bAffordable ||
    b.summary.rating - a.summary.rating ||
    aEta - bEta ||
    aMinPrice - bMinPrice ||
    a.summary.id.localeCompare(b.summary.id)
  );
}

export interface CatalogueService {
  searchRestaurants(
    userId: string,
    query: RestaurantSearchQuery,
  ): Promise<RestaurantSearchResponse>;
  searchDishes(userId: string, query: DishSearchQuery): Promise<DishSearchResponse>;
  getRestaurantById(userId: string, restaurantId: string): Promise<RestaurantDetailResponse>;
  getRestaurantMenu(
    userId: string,
    restaurantId: string,
    query: MenuQuery,
  ): Promise<RestaurantMenuResponse>;
}

/**
 * Reusable Commerce Catalogue & Deterministic Search Service.
 * Designed to be invoked identically by REST endpoints (Phase 2B) and
 * remote MCP tools (Phase 3) with zero duplicated business logic.
 */
export function createCatalogueService(params: {
  catalogueRepo: CatalogueRepository;
  profileService: ProfileService;
  deliverySpeedKmph: number;
}): CatalogueService {
  const { catalogueRepo, profileService, deliverySpeedKmph } = params;

  if (!Number.isFinite(deliverySpeedKmph) || deliverySpeedKmph <= 0) {
    throw new Error("deliverySpeedKmph must be a finite positive number.");
  }

  async function requireCompleteProfile(userId: string): Promise<UserProfile> {
    const res = await profileService.getProfile(userId);
    if (!res.isComplete || !res.profile) {
      throw new HttpError(
        400,
        "PROFILE_INCOMPLETE",
        `Complete your profile before browsing orderable catalogue (${res.missingFields.join(", ")}).`,
      );
    }
    return res.profile;
  }

  async function resolveUserLocation(profile: UserProfile): Promise<{
    coords: GeoPoint;
    locationSource: EtaLocationSource;
  }> {
    if (profile.lat !== null && profile.lng !== null) {
      return {
        coords: { lat: profile.lat, lng: profile.lng },
        locationSource: "profile_coordinates",
      };
    }
    const centroid = await catalogueRepo.getCityCentroid(profile.city);
    return { coords: centroid, locationSource: "city_centroid" };
  }

  function resolveEffectiveFilters(profile: UserProfile, query: RestaurantSearchQuery) {
    // Request parameters can ONLY narrow dietary constraints, never weaken profile diet.
    const requestedDiet: UserDiet | undefined = query.diet
      ? intersectDiets(query.diet, query.veg ? "veg" : undefined)
      : query.veg
        ? "veg"
        : undefined;

    const effectiveDiet = intersectDiets(profile.diet, requestedDiet);
    const requireJainFriendly = effectiveDiet === "jain" || query.jainFriendly === true;
    const combinedAllergens = combineAllergens(profile.allergens, query.allergens);
    const quantity = query.quantity ?? 1;

    // Derive conservative upper unit price bound for SQL pre-filtering when maxTotal is given.
    let sqlMaxUnitPriceInr = query.maxPrice;
    if (query.maxTotal !== undefined) {
      const unitCap = query.strictMaxTotal
        ? Math.floor((query.maxTotal - 1) / quantity)
        : Math.floor(query.maxTotal / quantity);
      sqlMaxUnitPriceInr =
        sqlMaxUnitPriceInr !== undefined ? Math.min(sqlMaxUnitPriceInr, unitCap) : unitCap;
    }

    return {
      requestedDiet,
      effectiveDiet,
      requireJainFriendly,
      combinedAllergens,
      quantity,
      sqlMaxUnitPriceInr,
      normalizedQuery: query.query ? normalizeSearchText(query.query) : undefined,
    };
  }

  function evaluateRecordToDto(
    record: CatalogueDishJoinRecord,
    profile: UserProfile,
    location: { coords: GeoPoint; locationSource: EtaLocationSource },
    query: RestaurantSearchQuery,
    effective: ReturnType<typeof resolveEffectiveFilters>,
  ): { dto: CatalogueDishDto; eligible: boolean; queryTier: number; failureReasons: string[] } {
    const eta = calculateDishEta({
      restaurantCoords: { lat: record.restaurant.lat, lng: record.restaurant.lng },
      userCoords: location.coords,
      locationSource: location.locationSource,
      prepMinutes: record.dish.prepMinutes,
      deliverySpeedKmph,
    });

    const eligibility = evaluateDishEligibility({
      userCity: profile.city,
      profileDiet: profile.diet,
      profileAllergens: profile.allergens,
      defaultBudgetInr: profile.defaultBudgetInr,
      restaurantCity: record.restaurant.city,
      restaurantIsOpen: record.restaurant.isOpen,
      dishName: record.dish.name,
      dishVegType: record.dish.vegType,
      dishJainFriendly: record.dish.jainFriendly,
      dishAllergens: record.dish.allergens,
      dishPriceInr: record.dish.priceInr,
      dishSpiceLevel: record.dish.spiceLevel,
      dishRating: record.dish.rating,
      dishEtaMinutes: eta.etaMinutes,
      requestedDiet: effective.requestedDiet,
      requestedAllergens: query.allergens,
      requireJainFriendly: query.jainFriendly,
      constraints: {
        minPriceInr: query.minPrice,
        maxPriceInr: query.maxPrice,
        maxTotalInr: query.maxTotal,
        strictMaxTotal: query.strictMaxTotal,
        minSpice: query.minSpice,
        maxSpice: query.maxSpice,
        minRating: query.minRating,
        maxEtaMinutes: query.maxEtaMinutes,
        quantity: effective.quantity,
      },
    });

    const minPriceOk = query.minPrice === undefined || record.dish.priceInr >= query.minPrice;
    const minRatingOk = query.minRating === undefined || record.dish.rating >= query.minRating;
    const eligible = eligibility.allowed && minPriceOk && minRatingOk;

    const dto: CatalogueDishDto = {
      id: record.dish.id,
      restaurantId: record.restaurant.id,
      restaurantName: record.restaurant.name,
      city: record.restaurant.city,
      cuisine: record.restaurant.cuisine,
      isOpen: record.restaurant.isOpen,
      name: record.dish.name,
      vegType: record.dish.vegType,
      jainFriendly: record.dish.jainFriendly,
      spiceLevel: record.dish.spiceLevel,
      declaredAllergens: [...record.dish.allergens],
      priceInr: record.dish.priceInr,
      prepMinutes: record.dish.prepMinutes,
      rating: record.dish.rating,
      eta,
      budget: {
        unitPriceInr: eligibility.budget.unitPriceInr,
        quantity: eligibility.budget.quantity,
        totalInr: eligibility.budget.totalInr,
        defaultBudgetInr: eligibility.budget.defaultBudgetInr,
        withinDefaultBudget: eligibility.budget.withinDefaultBudget,
        withinExplicitBudget: eligibility.budget.withinExplicitBudget,
        requiresHighValueConfirmation: eligibility.budget.requiresHighValueConfirmation,
      },
      orderable: eligible,
      safety: {
        effectiveDiet: eligibility.effectiveDiet,
        allergenStatus: eligibility.allergen.status,
        hardFailures: eligibility.hardFailures,
        warnings: eligibility.warnings,
        disclaimer: ALLERGEN_SAFETY_DISCLAIMER,
      },
    };

    return {
      dto,
      eligible,
      queryTier: getQueryMatchTier(record, effective.normalizedQuery),
      failureReasons: eligibility.hardFailures,
    };
  }

  /**
   * Computes strictly safe alternatives when zero strict matches exist.
   * NEVER relaxes safety rules (city, open status, diet, allergens, explicit price/total caps).
   */
  async function findSafeAlternatives(
    profile: UserProfile,
    location: { coords: GeoPoint; locationSource: EtaLocationSource },
    query: RestaurantSearchQuery,
    effective: ReturnType<typeof resolveEffectiveFilters>,
  ): Promise<{ noMatch: NoMatchInfo; alternatives: SafeAlternative[] }> {
    const reasons: string[] = [];
    const suggestedClarifications: string[] = [];

    if (query.query) {
      reasons.push(
        `No open, diet- and allergen-safe dishes matched "${query.query}" in ${profile.city}.`,
      );
      suggestedClarifications.push(
        `Would you like to broaden your search beyond "${query.query}" in ${profile.city}?`,
      );
    }
    if (query.cuisine) {
      reasons.push(
        `No eligible matches found under cuisine "${query.cuisine}" in ${profile.city}.`,
      );
      suggestedClarifications.push(`Would you like to explore other cuisines in ${profile.city}?`);
    }
    if (query.maxEtaMinutes !== undefined) {
      reasons.push(`No eligible matches arrived within ${query.maxEtaMinutes} minutes.`);
      suggestedClarifications.push(
        `Would you consider a slightly higher ETA than ${query.maxEtaMinutes} minutes?`,
      );
    }
    if (query.minSpice !== undefined || query.maxSpice !== undefined) {
      suggestedClarifications.push("Would you like to widen your spice-level range?");
    }
    if (query.maxTotal !== undefined || query.maxPrice !== undefined) {
      suggestedClarifications.push("Would you like to raise your explicit budget limit?");
    }
    if (reasons.length === 0) {
      reasons.push(`No eligible dishes matched all combined filters in ${profile.city}.`);
    }
    if (suggestedClarifications.length === 0) {
      suggestedClarifications.push("Could you clarify which preference you would like to relax?");
    }

    // Relax only non-safety filters (query, cuisine, maxEtaMinutes, spice, minRating)
    // while keeping city, isOpen, diet, allergens, and explicit price/total caps strict.
    const relaxedConstraints: string[] = [];
    if (query.query) relaxedConstraints.push("query");
    if (query.cuisine) relaxedConstraints.push("cuisine");
    if (query.maxEtaMinutes !== undefined) relaxedConstraints.push("maxEtaMinutes");
    if (query.minSpice !== undefined || query.maxSpice !== undefined) {
      relaxedConstraints.push("spiceRange");
    }
    if (query.minRating !== undefined) relaxedConstraints.push("minRating");

    if (relaxedConstraints.length === 0 || (effective.sqlMaxUnitPriceInr ?? 0) < 0) {
      return {
        noMatch: { reasons, suggestedClarifications },
        alternatives: [],
      };
    }

    const relaxedCandidates = await catalogueRepo.fetchSearchCandidates({
      city: profile.city,
      includeClosed: false,
      allowedVegTypes: ALLOWED_SQL_VEG_TYPES[effective.effectiveDiet],
      requireJainFriendly: effective.requireJainFriendly,
      maxUnitPriceInr: effective.sqlMaxUnitPriceInr,
    });

    const relaxedQuery: RestaurantSearchQuery = {
      ...query,
      query: undefined,
      cuisine: undefined,
      maxEtaMinutes: undefined,
      minSpice: undefined,
      maxSpice: undefined,
      minRating: undefined,
    };

    const safePool = relaxedCandidates
      .map((rec) =>
        evaluateRecordToDto(rec, profile, location, relaxedQuery, {
          ...effective,
          normalizedQuery: undefined,
        }),
      )
      .filter((entry) => entry.eligible);

    safePool.sort((a, b) => compareDishDtos(a, b, "relevance"));

    const alternatives: SafeAlternative[] = safePool
      .slice(0, MAX_SAFE_ALTERNATIVES)
      .map((entry) => ({
        relaxedConstraints,
        dish: entry.dto,
      }));

    return {
      noMatch: { reasons, suggestedClarifications },
      alternatives,
    };
  }

  return {
    async searchDishes(userId: string, query: DishSearchQuery): Promise<DishSearchResponse> {
      const profile = await requireCompleteProfile(userId);
      const location = await resolveUserLocation(profile);
      const effective = resolveEffectiveFilters(profile, query);

      const candidates =
        effective.sqlMaxUnitPriceInr !== undefined && effective.sqlMaxUnitPriceInr < 0
          ? []
          : await catalogueRepo.fetchSearchCandidates({
              city: profile.city,
              includeClosed: false,
              cuisine: query.cuisine,
              query: query.query,
              allowedVegTypes: ALLOWED_SQL_VEG_TYPES[effective.effectiveDiet],
              requireJainFriendly: effective.requireJainFriendly,
              minRating: query.minRating,
              minPriceInr: query.minPrice,
              maxUnitPriceInr: effective.sqlMaxUnitPriceInr,
              minSpice: query.minSpice,
              maxSpice: query.maxSpice,
            });

      const eligible = candidates
        .map((rec) => evaluateRecordToDto(rec, profile, location, query, effective))
        .filter((entry) => entry.eligible);

      eligible.sort((a, b) => compareDishDtos(a, b, query.sortBy));

      const total = eligible.length;
      const paged = eligible.slice(query.offset, query.offset + query.limit).map((e) => e.dto);

      const noMatchBundle =
        total === 0
          ? await findSafeAlternatives(profile, location, query, effective)
          : { noMatch: null, alternatives: [] };

      return {
        city: profile.city,
        appliedFilters: {
          effectiveDiet: effective.effectiveDiet,
          combinedAllergens: effective.combinedAllergens,
          query: query.query ?? null,
          cuisine: query.cuisine ?? null,
          quantity: effective.quantity,
          sortBy: query.sortBy,
        },
        results: paged,
        pagination: {
          total,
          limit: query.limit,
          offset: query.offset,
          hasMore: query.offset + paged.length < total,
        },
        noMatch: noMatchBundle.noMatch,
        alternatives: noMatchBundle.alternatives,
      };
    },

    async searchRestaurants(
      userId: string,
      query: RestaurantSearchQuery,
    ): Promise<RestaurantSearchResponse> {
      const profile = await requireCompleteProfile(userId);
      const location = await resolveUserLocation(profile);
      const effective = resolveEffectiveFilters(profile, query);

      const candidates =
        effective.sqlMaxUnitPriceInr !== undefined && effective.sqlMaxUnitPriceInr < 0
          ? []
          : await catalogueRepo.fetchSearchCandidates({
              city: profile.city,
              includeClosed: false,
              cuisine: query.cuisine,
              query: query.query,
              allowedVegTypes: ALLOWED_SQL_VEG_TYPES[effective.effectiveDiet],
              requireJainFriendly: effective.requireJainFriendly,
              minRating: query.minRating,
              minPriceInr: query.minPrice,
              maxUnitPriceInr: effective.sqlMaxUnitPriceInr,
              minSpice: query.minSpice,
              maxSpice: query.maxSpice,
            });

      // SAME-DISH MATCHING GUARANTEE:
      // Group only individually eligible dishes by restaurantId so a restaurant
      // qualifies ONLY when >= 1 single dish satisfies ALL constraints simultaneously.
      const byRestaurant = new Map<
        string,
        {
          restaurant: CatalogueDishJoinRecord["restaurant"];
          dishes: Array<{ dto: CatalogueDishDto; queryTier: number }>;
        }
      >();

      for (const rec of candidates) {
        const evaluated = evaluateRecordToDto(rec, profile, location, query, effective);
        if (!evaluated.eligible) {
          continue;
        }
        let bucket = byRestaurant.get(rec.restaurant.id);
        if (!bucket) {
          bucket = { restaurant: rec.restaurant, dishes: [] };
          byRestaurant.set(rec.restaurant.id, bucket);
        }
        bucket.dishes.push({ dto: evaluated.dto, queryTier: evaluated.queryTier });
      }

      const summaries: Array<{ summary: RestaurantSummaryDto; bestQueryTier: number }> = [];

      for (const bucket of byRestaurant.values()) {
        bucket.dishes.sort((a, b) => compareDishDtos(a, b, query.sortBy));
        const bestMatch = bucket.dishes[0];
        if (!bestMatch) continue;

        const prices = bucket.dishes.map((d) => d.dto.priceInr);
        const etas = bucket.dishes.map((d) => d.dto.eta.etaMinutes);
        const fastestDish = bucket.dishes.reduce((prev, curr) =>
          curr.dto.eta.etaMinutes < prev.dto.eta.etaMinutes ? curr : prev,
        );

        summaries.push({
          bestQueryTier: Math.min(...bucket.dishes.map((d) => d.queryTier)),
          summary: {
            id: bucket.restaurant.id,
            name: bucket.restaurant.name,
            city: bucket.restaurant.city,
            cuisine: bucket.restaurant.cuisine,
            rating: bucket.restaurant.rating,
            openHours: bucket.restaurant.openHours,
            isOpen: bucket.restaurant.isOpen,
            priceBand: bucket.restaurant.priceBand,
            availabilityStatus: bucket.restaurant.isOpen ? "OPEN" : "CLOSED",
            matchingDishCount: bucket.dishes.length,
            minMatchingPriceInr: Math.min(...prices),
            maxMatchingPriceInr: Math.max(...prices),
            eta: fastestDish.dto.eta,
            matchingDishEtaRange: {
              minMinutes: Math.min(...etas),
              maxMinutes: Math.max(...etas),
            },
            budgetStatus: bestMatch.dto.budget.withinDefaultBudget
              ? "WITHIN_DEFAULT_BUDGET"
              : "EXCEEDS_DEFAULT_BUDGET",
            sampleMatchingDishes: bucket.dishes
              .slice(0, SAMPLE_DISHES_PER_RESTAURANT)
              .map((d) => d.dto),
          },
        });
      }

      summaries.sort((a, b) => compareRestaurantSummaries(a, b, query.sortBy));

      const total = summaries.length;
      const paged = summaries.slice(query.offset, query.offset + query.limit).map((s) => s.summary);

      const noMatchBundle =
        total === 0
          ? await findSafeAlternatives(profile, location, query, effective)
          : { noMatch: null, alternatives: [] };

      return {
        city: profile.city,
        appliedFilters: {
          effectiveDiet: effective.effectiveDiet,
          combinedAllergens: effective.combinedAllergens,
          query: query.query ?? null,
          cuisine: query.cuisine ?? null,
          quantity: effective.quantity,
          sortBy: query.sortBy,
        },
        results: paged,
        pagination: {
          total,
          limit: query.limit,
          offset: query.offset,
          hasMore: query.offset + paged.length < total,
        },
        noMatch: noMatchBundle.noMatch,
        alternatives: noMatchBundle.alternatives,
      };
    },

    async getRestaurantById(
      userId: string,
      restaurantId: string,
    ): Promise<RestaurantDetailResponse> {
      const profile = await requireCompleteProfile(userId);
      const restaurant = await catalogueRepo.fetchRestaurantById(restaurantId);
      if (!restaurant) {
        throw new HttpError(404, "RESTAURANT_NOT_FOUND", `Restaurant not found: ${restaurantId}`);
      }

      const location = await resolveUserLocation(profile);
      const distanceKm = Number(
        haversineDistanceKm({ lat: restaurant.lat, lng: restaurant.lng }, location.coords).toFixed(
          2,
        ),
      );

      const allDishes = await catalogueRepo.fetchRestaurantDishes(restaurantId);
      const defaultEffective = resolveEffectiveFilters(profile, {
        quantity: 1,
        sortBy: "relevance",
        limit: 100,
        offset: 0,
      });

      const orderableItemCount = restaurant.isOpen
        ? allDishes.filter(
            (rec) =>
              evaluateRecordToDto(
                rec,
                profile,
                location,
                { quantity: 1, sortBy: "relevance", limit: 100, offset: 0 },
                defaultEffective,
              ).eligible,
          ).length
        : 0;

      const travelMinutes = calculateTravelMinutes(
        haversineDistanceKm({ lat: restaurant.lat, lng: restaurant.lng }, location.coords),
        deliverySpeedKmph,
      );

      return {
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          rating: restaurant.rating,
          openHours: restaurant.openHours,
          isOpen: restaurant.isOpen,
          priceBand: restaurant.priceBand,
          availabilityStatus: restaurant.isOpen ? "OPEN" : "CLOSED",
          distanceKm,
          locationSource: location.locationSource,
          isEstimated: true,
          orderableItemCount,
          totalDishCount: allDishes.length,
        },
        safetyNotice: !restaurant.isOpen
          ? "Restaurant is currently closed and cannot accept orders."
          : restaurant.city !== profile.city
            ? `Restaurant is outside your delivery city (${profile.city}). Estimated travel time (~${travelMinutes} min) is shown for reference only.`
            : ALLERGEN_SAFETY_DISCLAIMER,
      };
    },

    async getRestaurantMenu(
      userId: string,
      restaurantId: string,
      query: MenuQuery,
    ): Promise<RestaurantMenuResponse> {
      const profile = await requireCompleteProfile(userId);
      const restaurant = await catalogueRepo.fetchRestaurantById(restaurantId);
      if (!restaurant) {
        throw new HttpError(404, "RESTAURANT_NOT_FOUND", `Restaurant not found: ${restaurantId}`);
      }

      const location = await resolveUserLocation(profile);
      const effective = resolveEffectiveFilters(profile, query);
      const allDishes = await catalogueRepo.fetchRestaurantDishes(restaurantId);

      // Direct menu lookup still enforces profile diet, allergens, city, and closed status.
      const filtered = allDishes
        .filter((rec) => {
          if (effective.normalizedQuery) {
            return normalizeSearchText(rec.dish.name).includes(effective.normalizedQuery);
          }
          return true;
        })
        .map((rec) => evaluateRecordToDto(rec, profile, location, query, effective))
        // Keep closed/outside-city menu items visible as orderable: false when directly requested;
        // exclude diet/allergen/explicit-filter mismatches from orderable results.
        .filter((entry) => {
          if (!restaurant.isOpen || restaurant.city !== profile.city) {
            return true;
          }
          return entry.eligible;
        });

      filtered.sort((a, b) => compareDishDtos(a, b, query.sortBy));

      const orderableItemCount = filtered.filter((entry) => entry.eligible).length;
      const total = filtered.length;
      const paged = filtered.slice(query.offset, query.offset + query.limit).map((e) => e.dto);

      const noMatch: NoMatchInfo | null =
        total === 0
          ? {
              reasons: [
                `No menu items at ${restaurant.name} matched your dietary, allergen, and filter constraints.`,
              ],
              suggestedClarifications: [
                "Would you like to relax non-safety preferences or search another open restaurant?",
              ],
            }
          : !restaurant.isOpen
            ? {
                reasons: [`${restaurant.name} is currently closed and has no orderable items.`],
                suggestedClarifications: [
                  "Would you like to search open restaurants in your city instead?",
                ],
              }
            : null;

      return {
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          rating: restaurant.rating,
          openHours: restaurant.openHours,
          isOpen: restaurant.isOpen,
          priceBand: restaurant.priceBand,
          availabilityStatus: restaurant.isOpen ? "OPEN" : "CLOSED",
          orderableItemCount,
        },
        items: paged,
        pagination: {
          total,
          limit: query.limit,
          offset: query.offset,
          hasMore: query.offset + paged.length < total,
        },
        noMatch,
      };
    },
  };
}
