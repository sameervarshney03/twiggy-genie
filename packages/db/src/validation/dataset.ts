import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DATASET_CITIES,
  EXPECTED_DATASET_COUNTS,
  rawDishSchema,
  rawRestaurantSchema,
  type RawDish,
  type RawRestaurant,
} from "@twiggy/shared";
import { z } from "zod";

export interface ValidatedCatalogueDataset {
  restaurants: RawRestaurant[];
  dishes: RawDish[];
  summary: {
    restaurantCount: number;
    dishCount: number;
    cityCounts: Record<string, number>;
    closedRestaurantCount: number;
    zeroSpiceDishCount: number;
    dishesPerRestaurant: number;
  };
}

export interface DatasetValidationOptions {
  enforceOfficialCounts?: boolean;
}

/**
 * Validates restaurants & dishes payloads completely before any database write.
 * Preserves all original IDs, descriptions, allergen arrays, prices, and spice levels
 * including spice_level = 0.
 */
export function validateCatalogueDataset(
  rawRestaurantsInput: unknown,
  rawDishesInput: unknown,
  options: DatasetValidationOptions = {},
): ValidatedCatalogueDataset {
  const enforceOfficialCounts = options.enforceOfficialCounts ?? true;

  const restaurantsParsed = z.array(rawRestaurantSchema).safeParse(rawRestaurantsInput);
  if (!restaurantsParsed.success) {
    const sample = restaurantsParsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Restaurant dataset validation failed: ${sample}`);
  }

  const dishesParsed = z.array(rawDishSchema).safeParse(rawDishesInput);
  if (!dishesParsed.success) {
    const sample = dishesParsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Dish dataset validation failed: ${sample}`);
  }

  const restaurants = restaurantsParsed.data;
  const dishes = dishesParsed.data;

  // Duplicate restaurant ID detection
  const restaurantIds = new Set<string>();
  const cityCounts: Record<string, number> = {};
  let closedRestaurantCount = 0;

  for (const r of restaurants) {
    if (restaurantIds.has(r.id)) {
      throw new Error(`Duplicate restaurant ID detected: ${r.id}`);
    }
    restaurantIds.add(r.id);
    cityCounts[r.city] = (cityCounts[r.city] ?? 0) + 1;
    if (!r.is_open) {
      closedRestaurantCount++;
    }
  }

  // Duplicate dish ID & foreign key integrity detection
  const dishIds = new Set<string>();
  const dishCountByRestaurant = new Map<string, number>();
  let zeroSpiceDishCount = 0;

  for (const d of dishes) {
    if (dishIds.has(d.id)) {
      throw new Error(`Duplicate dish ID detected: ${d.id}`);
    }
    dishIds.add(d.id);

    if (!restaurantIds.has(d.restaurant_id)) {
      throw new Error(`Dish ${d.id} references unknown restaurant_id: ${d.restaurant_id}`);
    }

    dishCountByRestaurant.set(
      d.restaurant_id,
      (dishCountByRestaurant.get(d.restaurant_id) ?? 0) + 1,
    );
    if (d.spice_level === 0) {
      zeroSpiceDishCount++;
    }
  }

  if (enforceOfficialCounts) {
    if (restaurants.length !== EXPECTED_DATASET_COUNTS.restaurants) {
      throw new Error(
        `Expected ${EXPECTED_DATASET_COUNTS.restaurants} restaurants, got ${restaurants.length}`,
      );
    }
    if (dishes.length !== EXPECTED_DATASET_COUNTS.dishes) {
      throw new Error(`Expected ${EXPECTED_DATASET_COUNTS.dishes} dishes, got ${dishes.length}`);
    }
    const cityKeys = Object.keys(cityCounts);
    if (cityKeys.length !== EXPECTED_DATASET_COUNTS.cities) {
      throw new Error(`Expected ${EXPECTED_DATASET_COUNTS.cities} cities, got ${cityKeys.length}`);
    }
    for (const expectedCity of DATASET_CITIES) {
      if (!cityCounts[expectedCity]) {
        throw new Error(`Missing expected city in dataset: ${expectedCity}`);
      }
    }
    if (closedRestaurantCount !== EXPECTED_DATASET_COUNTS.closedRestaurants) {
      throw new Error(
        `Expected ${EXPECTED_DATASET_COUNTS.closedRestaurants} closed restaurants, got ${closedRestaurantCount}`,
      );
    }
    if (zeroSpiceDishCount !== EXPECTED_DATASET_COUNTS.zeroSpiceDishes) {
      throw new Error(
        `Expected ${EXPECTED_DATASET_COUNTS.zeroSpiceDishes} dishes with spice_level=0, got ${zeroSpiceDishCount}`,
      );
    }
    for (const rId of restaurantIds) {
      const count = dishCountByRestaurant.get(rId) ?? 0;
      if (count !== EXPECTED_DATASET_COUNTS.dishesPerRestaurant) {
        throw new Error(
          `Expected ${EXPECTED_DATASET_COUNTS.dishesPerRestaurant} dishes for restaurant ${rId}, got ${count}`,
        );
      }
    }
  }

  const dishesPerRestaurant =
    restaurants.length > 0 ? Math.round(dishes.length / restaurants.length) : 0;

  return {
    restaurants,
    dishes,
    summary: {
      restaurantCount: restaurants.length,
      dishCount: dishes.length,
      cityCounts,
      closedRestaurantCount,
      zeroSpiceDishCount,
      dishesPerRestaurant,
    },
  };
}

export function loadRawCatalogueFromDisk(repoRoot: string): ValidatedCatalogueDataset {
  const rawDir = path.join(repoRoot, "data", "raw");
  const restaurantsPath = path.join(rawDir, "restaurants.json");
  const dishesPath = path.join(rawDir, "dishes.json");

  if (!fs.existsSync(restaurantsPath) || !fs.existsSync(dishesPath)) {
    throw new Error(
      "Official raw dataset files not found under data/raw/ (expected restaurants.json and dishes.json).",
    );
  }

  const rawRestaurants: unknown = JSON.parse(fs.readFileSync(restaurantsPath, "utf8"));
  const rawDishes: unknown = JSON.parse(fs.readFileSync(dishesPath, "utf8"));

  return validateCatalogueDataset(rawRestaurants, rawDishes, { enforceOfficialCounts: true });
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function normalizeRestaurantForComparison(r: {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}): string {
  return JSON.stringify({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    descriptionSha256: sha256Hex(r.description),
    lat: Number(r.lat.toFixed(6)),
    lng: Number(r.lng.toFixed(6)),
    rating: Number(r.rating.toFixed(2)),
    openHours: r.openHours,
    isOpen: r.isOpen,
    priceBand: r.priceBand,
  });
}

export function normalizeDishForComparison(d: {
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
}): string {
  return JSON.stringify({
    id: d.id,
    restaurantId: d.restaurantId,
    name: d.name,
    vegType: d.vegType,
    jainFriendly: d.jainFriendly,
    spiceLevel: d.spiceLevel,
    allergens: [...d.allergens].sort(),
    priceInr: d.priceInr,
    prepMinutes: d.prepMinutes,
    rating: Number(d.rating.toFixed(2)),
  });
}
