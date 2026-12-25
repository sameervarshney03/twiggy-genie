import { z } from "zod";
import { DATASET_CUISINES } from "./constants.js";
import { ETA_LOCATION_SOURCES } from "./eta.js";
import { GUARDRAIL_REASON_CODES } from "./guardrails.js";
import {
  allergenTagSchema,
  datasetCitySchema,
  datasetDishSpiceLevelSchema,
  dishIdSchema,
  dishVegTypeSchema,
  positiveBudgetInrSchema,
  positiveQuantitySchema,
  priceInrSchema,
  ratingSchema,
  restaurantIdSchema,
  userDietSchema,
} from "./schemas.js";

export const SEARCH_SORT_OPTIONS = ["relevance", "rating", "price", "eta"] as const;
export type SearchSortOption = (typeof SEARCH_SORT_OPTIONS)[number];

/**
 * Query string coercion helpers ensuring invalid filter values fail with HTTP 400
 * rather than silently returning misleading empty results.
 */
const optionalBooleanQuerySchema = z.preprocess((value) => {
  if (value === undefined || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}, z.boolean().optional());

const optionalAllergensQuerySchema = z.preprocess((value) => {
  if (value === undefined || value === "") return undefined;
  if (Array.isArray(value)) {
    return value
      .flatMap((entry) => (typeof entry === "string" ? entry.split(",") : [entry]))
      .map((entry) => (typeof entry === "string" ? entry.trim() : entry))
      .filter((entry) => entry !== "");
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }
  return value;
}, z.array(allergenTagSchema).max(50).optional());

const optionalIntQuerySchema = (min: number, max: number) =>
  z.preprocess((value) => {
    if (value === undefined || value === "") return undefined;
    if (typeof value === "string" && !/^-?\d+$/.test(value.trim())) return value;
    const num = Number(value);
    return Number.isNaN(num) ? value : num;
  }, z.number().int().min(min).max(max).optional());

const optionalNumberQuerySchema = (min: number, max: number) =>
  z.preprocess((value) => {
    if (value === undefined || value === "") return undefined;
    if (typeof value === "string" && value.trim() === "") return value;
    const num = Number(value);
    return Number.isFinite(num) ? num : value;
  }, z.number().min(min).max(max).optional());

const optionalTrimmedStringSchema = z.preprocess((value) => {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    const normalized = value.trim().replace(/\s+/g, " ");
    return normalized.length === 0 ? undefined : normalized;
  }
  return value;
}, z.string().min(1).max(200).optional());

const baseCommerceFilterSchema = z
  .object({
    query: optionalTrimmedStringSchema,
    cuisine: z.enum(DATASET_CUISINES).optional(),
    veg: optionalBooleanQuerySchema,
    diet: userDietSchema.optional(),
    allergens: optionalAllergensQuerySchema,
    jainFriendly: optionalBooleanQuerySchema,
    minRating: optionalNumberQuerySchema(1, 5),
    minPrice: optionalIntQuerySchema(0, 10_000_000),
    maxPrice: optionalIntQuerySchema(0, 10_000_000),
    maxTotal: optionalIntQuerySchema(1, 10_000_000),
    strictMaxTotal: optionalBooleanQuerySchema,
    maxEtaMinutes: optionalIntQuerySchema(1, 240),
    minSpice: optionalIntQuerySchema(0, 5),
    maxSpice: optionalIntQuerySchema(0, 5),
    quantity: optionalIntQuerySchema(1, 1000).default(1),
    sortBy: z.enum(SEARCH_SORT_OPTIONS).default("relevance"),
    limit: optionalIntQuerySchema(1, 100).default(20),
    offset: optionalIntQuerySchema(0, 10_000).default(0),
  })
  .strict();

function refineFilterRanges(
  data: z.infer<typeof baseCommerceFilterSchema>,
  ctx: z.RefinementCtx,
): void {
  if (data.minPrice !== undefined && data.maxPrice !== undefined && data.minPrice > data.maxPrice) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "minPrice cannot be greater than maxPrice.",
      path: ["minPrice"],
    });
  }
  if (data.minSpice !== undefined && data.maxSpice !== undefined && data.minSpice > data.maxSpice) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "minSpice cannot be greater than maxSpice.",
      path: ["minSpice"],
    });
  }
}

export const restaurantSearchQuerySchema = baseCommerceFilterSchema.superRefine(refineFilterRanges);
export type RestaurantSearchQuery = z.infer<typeof restaurantSearchQuerySchema>;

export const dishSearchQuerySchema = baseCommerceFilterSchema.superRefine(refineFilterRanges);
export type DishSearchQuery = z.infer<typeof dishSearchQuerySchema>;

export const menuQuerySchema = baseCommerceFilterSchema.superRefine(refineFilterRanges);
export type MenuQuery = z.infer<typeof menuQuerySchema>;

export const restaurantIdParamSchema = z.object({
  restaurantId: restaurantIdSchema,
});

// ============================================================================
// Allowlisted Model-Safe Output DTOs (NO raw restaurant descriptions or secrets)
// ============================================================================

export const etaBreakdownSchema = z.object({
  distanceKm: z.number().nonnegative(),
  prepMinutes: z.number().int().positive(),
  travelMinutes: z.number().int().nonnegative(),
  etaMinutes: z.number().int().positive(),
  locationSource: z.enum(ETA_LOCATION_SOURCES),
  isEstimated: z.boolean(),
});

export const budgetStatusDtoSchema = z.object({
  unitPriceInr: priceInrSchema,
  quantity: positiveQuantitySchema,
  totalInr: priceInrSchema,
  defaultBudgetInr: positiveBudgetInrSchema,
  withinDefaultBudget: z.boolean(),
  withinExplicitBudget: z.boolean(),
  requiresHighValueConfirmation: z.boolean(),
});

export const safetySummaryDtoSchema = z.object({
  effectiveDiet: userDietSchema,
  allergenStatus: z.enum(["CLEAR", "CONFLICT", "INSUFFICIENT_DATA"]),
  hardFailures: z.array(z.enum(GUARDRAIL_REASON_CODES)),
  warnings: z.array(z.enum(GUARDRAIL_REASON_CODES)),
  disclaimer: z.string(),
});

export const catalogueDishDtoSchema = z.object({
  id: dishIdSchema,
  restaurantId: restaurantIdSchema,
  restaurantName: z.string(),
  city: datasetCitySchema,
  cuisine: z.enum(DATASET_CUISINES),
  isOpen: z.boolean(),
  name: z.string(),
  vegType: dishVegTypeSchema,
  jainFriendly: z.boolean(),
  spiceLevel: datasetDishSpiceLevelSchema,
  declaredAllergens: z.array(z.string()),
  priceInr: priceInrSchema,
  prepMinutes: z.number().int().positive(),
  rating: ratingSchema,
  eta: etaBreakdownSchema,
  budget: budgetStatusDtoSchema,
  orderable: z.boolean(),
  safety: safetySummaryDtoSchema,
});
export type CatalogueDishDto = z.infer<typeof catalogueDishDtoSchema>;

export const restaurantSummaryDtoSchema = z.object({
  id: restaurantIdSchema,
  name: z.string(),
  city: datasetCitySchema,
  cuisine: z.enum(DATASET_CUISINES),
  rating: ratingSchema,
  openHours: z.string(),
  isOpen: z.boolean(),
  priceBand: z.number().int().min(1).max(4),
  availabilityStatus: z.enum(["OPEN", "CLOSED"]),
  matchingDishCount: z.number().int().nonnegative(),
  minMatchingPriceInr: priceInrSchema.nullable(),
  maxMatchingPriceInr: priceInrSchema.nullable(),
  eta: etaBreakdownSchema.nullable(),
  matchingDishEtaRange: z
    .object({
      minMinutes: z.number().int().positive(),
      maxMinutes: z.number().int().positive(),
    })
    .nullable(),
  budgetStatus: z.enum(["WITHIN_DEFAULT_BUDGET", "EXCEEDS_DEFAULT_BUDGET"]).nullable(),
  sampleMatchingDishes: z.array(catalogueDishDtoSchema),
});
export type RestaurantSummaryDto = z.infer<typeof restaurantSummaryDtoSchema>;

export const paginationMetaSchema = z.object({
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

export const safeAlternativeSchema = z.object({
  relaxedConstraints: z.array(z.string()),
  dish: catalogueDishDtoSchema,
});
export type SafeAlternative = z.infer<typeof safeAlternativeSchema>;

export const noMatchInfoSchema = z.object({
  reasons: z.array(z.string()),
  suggestedClarifications: z.array(z.string()),
});
export type NoMatchInfo = z.infer<typeof noMatchInfoSchema>;

export const restaurantSearchResponseSchema = z.object({
  city: datasetCitySchema,
  appliedFilters: z.object({
    effectiveDiet: userDietSchema,
    combinedAllergens: z.array(z.string()),
    query: z.string().nullable(),
    cuisine: z.string().nullable(),
    quantity: positiveQuantitySchema,
    sortBy: z.enum(SEARCH_SORT_OPTIONS),
  }),
  results: z.array(restaurantSummaryDtoSchema),
  pagination: paginationMetaSchema,
  noMatch: noMatchInfoSchema.nullable(),
  alternatives: z.array(safeAlternativeSchema),
});
export type RestaurantSearchResponse = z.infer<typeof restaurantSearchResponseSchema>;

export const dishSearchResponseSchema = z.object({
  city: datasetCitySchema,
  appliedFilters: z.object({
    effectiveDiet: userDietSchema,
    combinedAllergens: z.array(z.string()),
    query: z.string().nullable(),
    cuisine: z.string().nullable(),
    quantity: positiveQuantitySchema,
    sortBy: z.enum(SEARCH_SORT_OPTIONS),
  }),
  results: z.array(catalogueDishDtoSchema),
  pagination: paginationMetaSchema,
  noMatch: noMatchInfoSchema.nullable(),
  alternatives: z.array(safeAlternativeSchema),
});
export type DishSearchResponse = z.infer<typeof dishSearchResponseSchema>;

export const restaurantDetailResponseSchema = z.object({
  restaurant: z.object({
    id: restaurantIdSchema,
    name: z.string(),
    city: datasetCitySchema,
    cuisine: z.enum(DATASET_CUISINES),
    rating: ratingSchema,
    openHours: z.string(),
    isOpen: z.boolean(),
    priceBand: z.number().int().min(1).max(4),
    availabilityStatus: z.enum(["OPEN", "CLOSED"]),
    distanceKm: z.number().nonnegative(),
    locationSource: z.enum(ETA_LOCATION_SOURCES),
    isEstimated: z.boolean(),
    orderableItemCount: z.number().int().nonnegative(),
    totalDishCount: z.number().int().nonnegative(),
  }),
  safetyNotice: z.string(),
});
export type RestaurantDetailResponse = z.infer<typeof restaurantDetailResponseSchema>;

export const restaurantMenuResponseSchema = z.object({
  restaurant: z.object({
    id: restaurantIdSchema,
    name: z.string(),
    city: datasetCitySchema,
    cuisine: z.enum(DATASET_CUISINES),
    rating: ratingSchema,
    openHours: z.string(),
    isOpen: z.boolean(),
    priceBand: z.number().int().min(1).max(4),
    availabilityStatus: z.enum(["OPEN", "CLOSED"]),
    orderableItemCount: z.number().int().nonnegative(),
  }),
  items: z.array(catalogueDishDtoSchema),
  pagination: paginationMetaSchema,
  noMatch: noMatchInfoSchema.nullable(),
});
export type RestaurantMenuResponse = z.infer<typeof restaurantMenuResponseSchema>;
