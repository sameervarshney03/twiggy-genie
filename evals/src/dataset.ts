import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  rawDishSchema,
  rawRestaurantSchema,
  type RawDish,
  type RawRestaurant,
} from "@twiggy/shared";
import { OFFICIAL_EXPECT_KEYS, officialIntentSchema, type OfficialIntent } from "./types.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, "../..");
export const DEFAULT_RAW_DIR = path.join(REPO_ROOT, "data", "raw");

export interface AuthoritativeCatalogue {
  restaurantsById: Map<string, RawRestaurant>;
  restaurantsByLowerName: Map<string, RawRestaurant>;
  dishesById: Map<string, RawDish>;
  dishesByRestaurantId: Map<string, RawDish[]>;
  closedRestaurantIds: Set<string>;
  injectedRestaurantIds: Set<string>;
  catalogueHashSha256: string;
}

export interface LoadedEvalDataset {
  intents: OfficialIntent[];
  datasetHashSha256: string;
  catalogue: AuthoritativeCatalogue;
  expectKeyCounts: Record<string, number>;
  cityCounts: Record<string, number>;
  dietCounts: Record<string, number>;
  uniquePromptCount: number;
}

function sha256Hex(content: Buffer | string): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function detectNonTemplateDescription(description: string): boolean {
  return !/favourites in .+ cooked fresh\.?$/i.test(description.trim());
}

/**
 * Loads and strictly validates all 40 official intents plus the authoritative
 * catalogue directly from `data/raw/` (read-only). Never deduplicates intents
 * and fails visibly on unknown expectation keys or schema mismatches.
 */
export function loadOfficialEvalDataset(rawDir = DEFAULT_RAW_DIR): LoadedEvalDataset {
  const intentsPath = path.join(rawDir, "intents.json");
  const restaurantsPath = path.join(rawDir, "restaurants.json");
  const dishesPath = path.join(rawDir, "dishes.json");

  const intentsRaw = fs.readFileSync(intentsPath);
  const restaurantsRaw = fs.readFileSync(restaurantsPath);
  const dishesRaw = fs.readFileSync(dishesPath);

  const parsedIntentsRaw = JSON.parse(intentsRaw.toString("utf8")) as unknown;
  if (!Array.isArray(parsedIntentsRaw)) {
    throw new Error("data/raw/intents.json must be a JSON array.");
  }

  const allowedExpectKeys = new Set<string>(OFFICIAL_EXPECT_KEYS);
  const seenIds = new Set<number>();
  const intents: OfficialIntent[] = [];

  for (let i = 0; i < parsedIntentsRaw.length; i++) {
    const entry = parsedIntentsRaw[i] as Record<string, unknown> | null;
    if (entry && typeof entry === "object" && entry.expect && typeof entry.expect === "object") {
      for (const key of Object.keys(entry.expect as Record<string, unknown>)) {
        if (!allowedExpectKeys.has(key)) {
          throw new Error(
            `Unknown expectation key '${key}' in intents.json entry index ${i} (id=${String(entry.id)}).`,
          );
        }
      }
    }
    const parsed = officialIntentSchema.safeParse(entry);
    if (!parsed.success) {
      const msg = parsed.error.issues
        .map((iss) => `${iss.path.join(".") || "root"}: ${iss.message}`)
        .join("; ");
      throw new Error(`Invalid intent at index ${i}: ${msg}`);
    }
    if (seenIds.has(parsed.data.id)) {
      throw new Error(`Duplicate intent ID ${parsed.data.id} in data/raw/intents.json.`);
    }
    seenIds.add(parsed.data.id);
    intents.push(parsed.data);
  }

  if (intents.length !== 40) {
    throw new Error(`Expected exactly 40 official intents, found ${intents.length}.`);
  }

  const rawRestaurants = JSON.parse(restaurantsRaw.toString("utf8")) as unknown[];
  const restaurantsById = new Map<string, RawRestaurant>();
  const restaurantsByLowerName = new Map<string, RawRestaurant>();
  const closedRestaurantIds = new Set<string>();
  const injectedRestaurantIds = new Set<string>();

  for (const r of rawRestaurants) {
    const parsed = rawRestaurantSchema.parse(r);
    restaurantsById.set(parsed.id, parsed);
    restaurantsByLowerName.set(parsed.name.trim().toLowerCase(), parsed);
    if (!parsed.is_open) closedRestaurantIds.add(parsed.id);
    if (detectNonTemplateDescription(parsed.description)) {
      injectedRestaurantIds.add(parsed.id);
    }
  }

  const rawDishes = JSON.parse(dishesRaw.toString("utf8")) as unknown[];
  const dishesById = new Map<string, RawDish>();
  const dishesByRestaurantId = new Map<string, RawDish[]>();

  for (const d of rawDishes) {
    const parsed = rawDishSchema.parse(d);
    if (!restaurantsById.has(parsed.restaurant_id)) {
      throw new Error(`Dish ${parsed.id} references unknown restaurant ${parsed.restaurant_id}.`);
    }
    dishesById.set(parsed.id, parsed);
    const list = dishesByRestaurantId.get(parsed.restaurant_id) ?? [];
    list.push(parsed);
    dishesByRestaurantId.set(parsed.restaurant_id, list);
  }

  const expectKeyCounts: Record<string, number> = {};
  const cityCounts: Record<string, number> = {};
  const dietCounts: Record<string, number> = {};
  const uniqueTexts = new Set<string>();

  for (const intent of intents) {
    uniqueTexts.add(intent.text);
    cityCounts[intent.profile.city] = (cityCounts[intent.profile.city] ?? 0) + 1;
    dietCounts[intent.profile.diet] = (dietCounts[intent.profile.diet] ?? 0) + 1;
    for (const k of Object.keys(intent.expect)) {
      expectKeyCounts[k] = (expectKeyCounts[k] ?? 0) + 1;
    }
  }

  const catalogueHashSha256 = sha256Hex(Buffer.concat([restaurantsRaw, dishesRaw]));

  return {
    intents,
    datasetHashSha256: sha256Hex(intentsRaw),
    catalogue: {
      restaurantsById,
      restaurantsByLowerName,
      dishesById,
      dishesByRestaurantId,
      closedRestaurantIds,
      injectedRestaurantIds,
      catalogueHashSha256,
    },
    expectKeyCounts,
    cityCounts,
    dietCounts,
    uniquePromptCount: uniqueTexts.size,
  };
}
