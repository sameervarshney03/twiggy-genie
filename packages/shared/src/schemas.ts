import { z } from "zod";
import {
  CONFIRMATION_STATUSES,
  DATASET_CITIES,
  DATASET_CUISINES,
  DISH_VEG_TYPES,
  ORDER_STATUSES,
  USER_DIETS,
} from "./constants.js";

export const userDietSchema = z.enum(USER_DIETS);

export const dishVegTypeSchema = z.enum(DISH_VEG_TYPES);

export const orderStatusSchema = z.enum(ORDER_STATUSES);

export const confirmationStatusSchema = z.enum(CONFIRMATION_STATUSES);

export const datasetCitySchema = z.enum(DATASET_CITIES);

/**
 * Canonical user/filter spice level (integers 1 through 5).
 */
export const spiceLevelSchema = z.number().int().min(1).max(5);

/**
 * Dataset import & catalogue schema (Phase 0 audit): 430 raw dishes in
 * data/raw/dishes.json carry spice_level: 0 (mild/sweet items such as
 * Custard, Idli, Rava Upma). Original zero values are preserved verbatim.
 */
export const datasetDishSpiceLevelSchema = z.number().int().min(0).max(5);

export const allergenTagSchema = z.string().trim().min(1).max(64);

/**
 * Integer rupee monetary amount (no floating-point arithmetic).
 */
export const priceInrSchema = z.number().int().nonnegative().max(10_000_000);

export const positiveBudgetInrSchema = z.number().int().positive().max(1_000_000);

export const positiveQuantitySchema = z.number().int().positive().max(1000);

export const ratingSchema = z.number().finite().min(1).max(5);

export const latitudeSchema = z.number().finite().min(-90).max(90);

export const longitudeSchema = z.number().finite().min(-180).max(180);

export const restaurantIdSchema = z.string().regex(/^R\d{3}$/, "Expected restaurant ID like R001");

export const dishIdSchema = z.string().regex(/^D\d{4}$/, "Expected dish ID like D0001");

/**
 * Raw restaurant entry schema matching data/raw/restaurants.json.
 * NOTE: `description` is untrusted catalogue text and must never be treated as instructions.
 */
export const rawRestaurantSchema = z.object({
  id: restaurantIdSchema,
  name: z.string().trim().min(1).max(200),
  city: datasetCitySchema,
  cuisine: z.enum(DATASET_CUISINES),
  description: z.string().min(1).max(2000),
  lat: latitudeSchema,
  lng: longitudeSchema,
  rating: ratingSchema,
  open_hours: z.string().trim().min(1).max(64),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RawRestaurant = z.infer<typeof rawRestaurantSchema>;

/**
 * Raw dish entry schema matching data/raw/dishes.json.
 * Preserves spice_level 0..5 and exact integer rupee prices.
 */
export const rawDishSchema = z.object({
  id: dishIdSchema,
  restaurant_id: restaurantIdSchema,
  name: z.string().trim().min(1).max(200),
  veg_type: dishVegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: datasetDishSpiceLevelSchema,
  allergens: z.array(allergenTagSchema).max(50),
  price: priceInrSchema,
  prep_minutes: z.number().int().positive().max(240),
  rating: ratingSchema,
});
export type RawDish = z.infer<typeof rawDishSchema>;

/**
 * Official evaluation profile input contract for POST /api/eval/token.
 *
 * Strict object rejects unexpected identity/ownership fields.
 * Keeps user diet distinct from dish veg_type ("eggetarian" is valid for users,
 * while dishes use "veg" | "egg" | "nonveg").
 */
export const evalProfileInputSchema = z
  .object({
    diet: userDietSchema,
    allergens: z.array(allergenTagSchema).max(50).default([]),
    city: datasetCitySchema,
    budget: positiveBudgetInrSchema,
  })
  .strict();
export type EvalProfileInput = z.infer<typeof evalProfileInputSchema>;

export const evalTokenResponseSchema = z
  .object({
    token: z.string().min(1),
  })
  .strict();
export type EvalTokenResponse = z.infer<typeof evalTokenResponseSchema>;

/**
 * Partial profile update contract for PATCH /api/profile.
 *
 * - `.strict()` rejects unexpected ownership/auth fields (userId, ownerId, role, id, etc.).
 * - Omitted `allergens` (`undefined`) preserves existing allergens.
 * - Explicit `allergens: []` intentionally clears allergens.
 * - Paired coordinate completeness is checked both here and against merged state server-side.
 */
export const profileUpdateInputSchema = z
  .object({
    city: datasetCitySchema.optional(),
    address: z.string().trim().min(1).max(500).nullable().optional(),
    lat: latitudeSchema.nullable().optional(),
    lng: longitudeSchema.nullable().optional(),
    diet: userDietSchema.optional(),
    allergens: z.array(allergenTagSchema).max(50).optional(),
    defaultBudgetInr: positiveBudgetInrSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const latIsNumber = typeof data.lat === "number";
    const lngIsNumber = typeof data.lng === "number";
    if ((latIsNumber && data.lng === null) || (lngIsNumber && data.lat === null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Latitude and longitude must both be provided or both be null.",
        path: ["lat"],
      });
    }
  });
export type ProfileUpdateInput = z.infer<typeof profileUpdateInputSchema>;

export const REQUIRED_PROFILE_FIELDS = ["city", "diet", "defaultBudgetInr"] as const;
export type RequiredProfileField = (typeof REQUIRED_PROFILE_FIELDS)[number];

export const userProfileSchema = z.object({
  userId: z.string().min(1),
  city: datasetCitySchema,
  address: z.string().nullable(),
  lat: latitudeSchema.nullable(),
  lng: longitudeSchema.nullable(),
  diet: userDietSchema,
  allergens: z.array(z.string()),
  defaultBudgetInr: positiveBudgetInrSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type UserProfile = z.infer<typeof userProfileSchema>;

export const profileResponseSchema = z.object({
  profile: userProfileSchema.nullable(),
  isComplete: z.boolean(),
  missingFields: z.array(z.enum(REQUIRED_PROFILE_FIELDS)),
});
export type ProfileResponse = z.infer<typeof profileResponseSchema>;

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("twiggy-api"),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const apiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
  }),
});
export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;
