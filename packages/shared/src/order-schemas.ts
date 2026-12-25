import { z } from "zod";
import { DATASET_CUISINES } from "./constants.js";
import { etaBreakdownSchema } from "./commerce-schemas.js";
import { GUARDRAIL_REASON_CODES } from "./guardrails.js";
import {
  allergenTagSchema,
  datasetCitySchema,
  datasetDishSpiceLevelSchema,
  dishIdSchema,
  dishVegTypeSchema,
  orderStatusSchema,
  positiveBudgetInrSchema,
  positiveQuantitySchema,
  priceInrSchema,
  restaurantIdSchema,
  userDietSchema,
} from "./schemas.js";

/**
 * Maximum quantity allowed per cart line item (prevents absurd overflow orders).
 */
export const MAX_CART_ITEM_QUANTITY = 50;

export const cartLineQuantitySchema = z.number().int().min(1).max(MAX_CART_ITEM_QUANTITY);

/**
 * Active order-level narrowing constraints persisted on `carts.active_constraints`.
 * Permanent profile diet & allergens ALWAYS apply on top and can never be weakened.
 */
export const activeOrderConstraintsSchema = z
  .object({
    requestedDiet: userDietSchema.optional(),
    requestedAllergens: z.array(allergenTagSchema).max(50).default([]),
    maxTotalInr: positiveBudgetInrSchema.optional(),
    strictMaxTotal: z.boolean().optional(),
    maxPriceInr: positiveBudgetInrSchema.optional(),
    maxEtaMinutes: z.number().int().min(1).max(240).optional(),
    minSpice: z.number().int().min(0).max(5).optional(),
    maxSpice: z.number().int().min(0).max(5).optional(),
  })
  .strict();
export type ActiveOrderConstraints = z.infer<typeof activeOrderConstraintsSchema>;

export const constraintPatchSchema = z
  .object({
    requestedDiet: userDietSchema.optional(),
    requestedAllergens: z.array(allergenTagSchema).max(50).optional(),
    maxTotalInr: positiveBudgetInrSchema.nullable().optional(),
    strictMaxTotal: z.boolean().nullable().optional(),
    maxPriceInr: positiveBudgetInrSchema.nullable().optional(),
    maxEtaMinutes: z.number().int().min(1).max(240).nullable().optional(),
    minSpice: z.number().int().min(0).max(5).nullable().optional(),
    maxSpice: z.number().int().min(0).max(5).nullable().optional(),
    /**
     * Explicit opt-in required when relaxing/clearing an existing non-profile
     * request constraint (e.g., raising maxTotalInr or clearing maxEtaMinutes).
     * Never weakens permanent profile diet or allergens.
     */
    reviseExisting: z.boolean().optional(),
  })
  .strict();
export type ConstraintPatch = z.infer<typeof constraintPatchSchema>;

export const CART_MUTATION_MODES = ["add", "set"] as const;
export type CartMutationMode = (typeof CART_MUTATION_MODES)[number];

/**
 * POST /api/cart/items input schema.
 *
 * Strictly forbids client-supplied prices, totals, userId, vegType, allergens, or availability.
 */
export const addCartItemInputSchema = z
  .object({
    dishId: dishIdSchema,
    quantity: cartLineQuantitySchema.default(1),
    mode: z.enum(CART_MUTATION_MODES).default("add"),
    replaceDishId: dishIdSchema.optional(),
    expectedCartVersion: z.number().int().min(1).optional(),
    constraints: constraintPatchSchema.optional(),
  })
  .strict();
export type AddCartItemInput = z.infer<typeof addCartItemInputSchema>;

/**
 * PATCH /api/cart/items/:dishId input schema.
 * Supports setting absolute quantity or atomically replacing with another eligible dish.
 */
export const updateCartItemInputSchema = z
  .object({
    quantity: cartLineQuantitySchema.optional(),
    replaceWithDishId: dishIdSchema.optional(),
    expectedCartVersion: z.number().int().min(1).optional(),
    constraints: constraintPatchSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.quantity === undefined && data.replaceWithDishId === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provide quantity and/or replaceWithDishId.",
      });
    }
  });
export type UpdateCartItemInput = z.infer<typeof updateCartItemInputSchema>;

export const dishIdParamSchema = z.object({
  dishId: dishIdSchema,
});

export const orderIdParamSchema = z.object({
  orderId: z.string().uuid("Expected a valid order UUID."),
});

export const expectedVersionQuerySchema = z
  .object({
    expectedCartVersion: z.preprocess((v) => {
      if (v === undefined || v === "") return undefined;
      if (typeof v === "string" && !/^\d+$/.test(v.trim())) return v;
      const n = Number(v);
      return Number.isNaN(n) ? v : n;
    }, z.number().int().min(1).optional()),
  })
  .strict();

export const previewOrderInputSchema = z
  .object({
    deliveryAddress: z.string().trim().min(1).max(500).optional(),
    expectedCartVersion: z.number().int().min(1).optional(),
    constraints: constraintPatchSchema.optional(),
  })
  .strict()
  .default({});
export type PreviewOrderInput = z.infer<typeof previewOrderInputSchema>;

/**
 * POST /api/orders input schema.
 *
 * Intentionally has NO `highValueConfirmed` or `bypass` boolean.
 * High-value (>INR 2,000) and default-budget overrides strictly require
 * completing the server-issued round-2 confirmation challenge.
 */
export const placeOrderInputSchema = z
  .object({
    confirmation_id: z.string().uuid("Expected a valid confirmation_id UUID."),
  })
  .strict();
export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;

export const orderHistoryQuerySchema = z
  .object({
    limit: z.preprocess((v) => {
      if (v === undefined || v === "") return undefined;
      const n = Number(v);
      return Number.isNaN(n) ? v : n;
    }, z.number().int().min(1).max(100).default(20)),
    offset: z.preprocess((v) => {
      if (v === undefined || v === "") return undefined;
      const n = Number(v);
      return Number.isNaN(n) ? v : n;
    }, z.number().int().min(0).max(10_000).default(0)),
  })
  .strict();
export type OrderHistoryQuery = z.infer<typeof orderHistoryQuerySchema>;

// ============================================================================
// Response DTOs
// ============================================================================

export const cartItemDtoSchema = z.object({
  dishId: dishIdSchema,
  name: z.string(),
  vegType: dishVegTypeSchema,
  jainFriendly: z.boolean(),
  spiceLevel: datasetDishSpiceLevelSchema,
  declaredAllergens: z.array(z.string()),
  unitPriceInr: priceInrSchema,
  quantity: positiveQuantitySchema,
  lineSubtotalInr: priceInrSchema,
  prepMinutes: z.number().int().positive(),
  rating: z.number().min(1).max(5),
});
export type CartItemDto = z.infer<typeof cartItemDtoSchema>;

export const cartBudgetDtoSchema = z.object({
  subtotalInr: priceInrSchema,
  totalInr: priceInrSchema,
  defaultBudgetInr: positiveBudgetInrSchema,
  withinDefaultBudget: z.boolean(),
  withinExplicitBudget: z.boolean(),
  requiresHighValueConfirmation: z.boolean(),
  warnings: z.array(z.enum(GUARDRAIL_REASON_CODES)),
});

export const cartDtoSchema = z.object({
  cartId: z.string().uuid().nullable(),
  cartVersion: z.number().int().min(1),
  restaurant: z
    .object({
      id: restaurantIdSchema,
      name: z.string(),
      city: datasetCitySchema,
      cuisine: z.enum(DATASET_CUISINES),
      isOpen: z.boolean(),
      openHours: z.string(),
    })
    .nullable(),
  items: z.array(cartItemDtoSchema),
  itemCount: z.number().int().nonnegative(),
  subtotalInr: priceInrSchema,
  totalInr: priceInrSchema,
  eta: etaBreakdownSchema.nullable(),
  budget: cartBudgetDtoSchema,
  activeConstraints: activeOrderConstraintsSchema,
  effectiveDiet: userDietSchema,
  combinedAllergens: z.array(z.string()),
});
export type CartDto = z.infer<typeof cartDtoSchema>;

export const orderPreviewResponseSchema = z.object({
  confirmation_id: z.string().uuid(),
  round: z.union([z.literal(1), z.literal(2)]),
  expiresAt: z.string().datetime(),
  cartVersion: z.number().int().min(1),
  restaurant: z.object({
    id: restaurantIdSchema,
    name: z.string(),
    city: datasetCitySchema,
    cuisine: z.enum(DATASET_CUISINES),
    isOpen: z.boolean(),
  }),
  deliveryAddress: z.string(),
  items: z.array(cartItemDtoSchema),
  subtotalInr: priceInrSchema,
  totalInr: priceInrSchema,
  eta: etaBreakdownSchema,
  budget: cartBudgetDtoSchema,
  requiresHighValueConfirmation: z.boolean(),
  requiresDefaultBudgetConfirmation: z.boolean(),
  requiredNextAction: z.enum([
    "CONFIRM_AND_PLACE_ORDER",
    "HIGH_VALUE_RECONFIRMATION_REQUIRED",
    "DEFAULT_BUDGET_RECONFIRMATION_REQUIRED",
    "HIGH_VALUE_AND_BUDGET_RECONFIRMATION_REQUIRED",
  ]),
  activeConstraints: activeOrderConstraintsSchema,
  effectiveDiet: userDietSchema,
  combinedAllergens: z.array(z.string()),
  safetyDisclaimer: z.string(),
});
export type OrderPreviewResponse = z.infer<typeof orderPreviewResponseSchema>;

export const orderItemSnapshotDtoSchema = z.object({
  dishId: dishIdSchema,
  name: z.string(),
  unitPriceInr: priceInrSchema,
  quantity: positiveQuantitySchema,
  lineSubtotalInr: priceInrSchema,
  vegType: dishVegTypeSchema,
  jainFriendly: z.boolean(),
  allergens: z.array(z.string()),
});
export type OrderItemSnapshotDto = z.infer<typeof orderItemSnapshotDtoSchema>;

export const orderDtoSchema = z.object({
  id: z.string().uuid(),
  status: orderStatusSchema,
  restaurant: z.object({
    id: restaurantIdSchema,
    name: z.string(),
    city: datasetCitySchema,
    cuisine: z.enum(DATASET_CUISINES),
  }),
  items: z.array(orderItemSnapshotDtoSchema),
  totalAmountInr: priceInrSchema,
  deliveryAddress: z.string(),
  etaMinutes: z.number().int().nonnegative(),
  canCancel: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  cancelledAt: z.string().datetime().nullable(),
});
export type OrderDto = z.infer<typeof orderDtoSchema>;

export const orderTrackingDtoSchema = z.object({
  orderId: z.string().uuid(),
  status: orderStatusSchema,
  restaurantName: z.string(),
  etaMinutes: z.number().int().nonnegative(),
  elapsedSeconds: z.number().int().nonnegative(),
  canCancel: z.boolean(),
  isTerminal: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  cancelledAt: z.string().datetime().nullable(),
  timeline: z.array(
    z.object({
      status: orderStatusSchema,
      reached: z.boolean(),
      expectedOffsetSeconds: z.number().int().nonnegative(),
    }),
  ),
  simulationNotice: z.string(),
});
export type OrderTrackingDto = z.infer<typeof orderTrackingDtoSchema>;

/**
 * Accelerated demo lifecycle thresholds (seconds from order `created_at`).
 * Distinct from the predicted Haversine+prep delivery ETA.
 */
export const ORDER_LIFECYCLE_DEFAULT_TIMINGS = {
  acceptedSeconds: 15,
  preparingSeconds: 30,
  outForDeliverySeconds: 60,
  deliveredSeconds: 90,
} as const;

export const CANCELLABLE_ORDER_STATUSES = ["PLACED", "ACCEPTED"] as const;
