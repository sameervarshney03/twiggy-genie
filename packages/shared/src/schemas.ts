import { z } from "zod";
import { DISH_VEG_TYPES, ORDER_STATUSES, USER_DIETS } from "./constants.js";

export const userDietSchema = z.enum(USER_DIETS);

export const dishVegTypeSchema = z.enum(DISH_VEG_TYPES);

export const orderStatusSchema = z.enum(ORDER_STATUSES);

/**
 * Canonical user/filter spice level (integers 1 through 5).
 */
export const spiceLevelSchema = z.number().int().min(1).max(5);

/**
 * Dataset import note (Phase 0 audit): 430 raw dishes in data/raw/dishes.json
 * carry spice_level: 0 (mild/sweet items such as Custard, Idli, Rava Upma).
 * Use this schema only when ingesting raw dataset records in Phase 1B.
 */
export const datasetDishSpiceLevelSchema = z.number().int().min(0).max(5);

export const allergenTagSchema = z.string().trim().min(1).max(64);

/**
 * Official evaluation profile input contract for POST /api/eval/token.
 *
 * Keeps user diet distinct from dish veg_type ("eggetarian" is valid for users,
 * while dishes use "veg" | "egg" | "nonveg").
 */
export const evalProfileInputSchema = z.object({
  diet: userDietSchema,
  allergens: z.array(allergenTagSchema).max(50).default([]),
  city: z.string().trim().min(1).max(100),
  budget: z.number().finite().positive().max(1_000_000),
});
export type EvalProfileInput = z.infer<typeof evalProfileInputSchema>;

export const evalTokenResponseSchema = z.object({
  token: z.string().min(1),
});
export type EvalTokenResponse = z.infer<typeof evalTokenResponseSchema>;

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
