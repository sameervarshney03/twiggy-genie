import {
  DATASET_CUISINES,
  SEARCH_SORT_OPTIONS,
  allergenTagSchema,
  cartDtoSchema,
  cartLineQuantitySchema,
  constraintPatchSchema,
  dishIdSchema,
  orderDtoSchema,
  orderPreviewResponseSchema,
  orderTrackingDtoSchema,
  restaurantIdSchema,
  restaurantMenuResponseSchema,
  restaurantSearchResponseSchema,
  userDietSchema,
} from "@twiggy/shared";
import { z } from "zod";

/**
 * Shared optional filter fields aligned with Phase 2B commerce schemas.
 * Flat Zod objects with `.strict()` ensure clean JSON Schema output in `tools/list`
 * and reject unexpected identity, ownership, pricing, or bypass arguments.
 */
const mcpFilterFields = {
  query: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Search text matching dish name, restaurant name, or cuisine."),
  cuisine: z
    .enum(DATASET_CUISINES)
    .optional()
    .describe("Optional cuisine filter from the supported catalogue cuisines."),
  veg: z
    .boolean()
    .optional()
    .describe(
      "When true, restricts results to vegetarian dishes only (never relaxes profile diet).",
    ),
  diet: userDietSchema
    .optional()
    .describe("Optional narrowing diet filter. Intersected with profile diet; never weakens it."),
  allergens: z
    .array(allergenTagSchema)
    .max(50)
    .optional()
    .describe(
      "Additional allergens to exclude on top of the authenticated user's profile allergens.",
    ),
  jainFriendly: z
    .boolean()
    .optional()
    .describe("When true, returns only veg dishes explicitly marked jain_friendly."),
  minRating: z.number().min(1).max(5).optional().describe("Minimum rating (1.0 to 5.0)."),
  minPrice: z
    .number()
    .int()
    .min(0)
    .max(10_000_000)
    .optional()
    .describe("Minimum dish unit price in integer INR."),
  maxPrice: z
    .number()
    .int()
    .min(0)
    .max(10_000_000)
    .optional()
    .describe("Maximum dish unit price in integer INR."),
  maxTotal: z
    .number()
    .int()
    .min(1)
    .max(10_000_000)
    .optional()
    .describe("Maximum total order cost (unit price * quantity) in integer INR."),
  strictMaxTotal: z
    .boolean()
    .optional()
    .describe(
      "When true, requires total < maxTotal (strict 'under'); otherwise total <= maxTotal.",
    ),
  maxEtaMinutes: z
    .number()
    .int()
    .min(1)
    .max(240)
    .optional()
    .describe("Maximum estimated delivery time in minutes (prep + Haversine travel)."),
  minSpice: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Minimum spice level (0 to 5; 0 preserves unspiced/mild dataset items)."),
  maxSpice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0 to 5)."),
  quantity: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .describe("Intended quantity used for maxTotal evaluation (defaults to 1)."),
  sortBy: z
    .enum(SEARCH_SORT_OPTIONS)
    .optional()
    .describe("Deterministic ranking mode: relevance (default), rating, price, or eta."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Maximum number of results to return (default 20, max 50 for concise tool output)."),
  offset: z.number().int().min(0).max(10_000).optional().describe("Pagination offset (default 0)."),
};

// 1. search_restaurants
export const searchRestaurantsInputSchema = z.object(mcpFilterFields).strict();
export const searchRestaurantsOutputSchema = restaurantSearchResponseSchema;

// 2. get_menu
export const getMenuInputSchema = z
  .object({
    restaurant_id: restaurantIdSchema.describe("Official restaurant ID (e.g., R001)."),
    ...mcpFilterFields,
  })
  .strict();
export const getMenuOutputSchema = restaurantMenuResponseSchema;

// 3. add_to_cart (supports add, set, atomic replace, remove, and explicit clear)
export const MCP_CART_MODES = ["add", "set", "replace", "remove", "clear"] as const;
export type McpCartMode = (typeof MCP_CART_MODES)[number];

export const addToCartInputSchema = z
  .object({
    dish_id: dishIdSchema
      .optional()
      .describe(
        "Official dish ID (e.g., D0001). Required for mode 'add', 'set', 'replace' (new dish), and 'remove'. Omit only for mode 'clear'.",
      ),
    quantity: cartLineQuantitySchema
      .optional()
      .describe("Positive integer quantity (1..50). Defaults to 1 for 'add' and 'replace'."),
    mode: z
      .enum(MCP_CART_MODES)
      .optional()
      .describe(
        "Cart mutation mode: 'add' (default, increments existing quantity), 'set' (sets absolute quantity), 'replace' (atomically swaps replaceDishId with dish_id), 'remove' (removes dish_id), or 'clear' (explicitly empties the cart).",
      ),
    replaceDishId: dishIdSchema
      .optional()
      .describe(
        "Required when mode is 'replace': the existing cart dish ID to atomically swap out only after dish_id passes all safety checks.",
      ),
    expectedCartVersion: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("Optional optimistic concurrency guard matching the latest cartVersion."),
    constraints: constraintPatchSchema
      .optional()
      .describe(
        "Optional order-level narrowing constraints to persist on the cart (e.g., requestedAllergens, requestedDiet, maxTotalInr, strictMaxTotal, maxEtaMinutes, minSpice, maxSpice). Omitting a field never removes an existing hard constraint; permanent profile restrictions can never be weakened.",
      ),
  })
  .strict();
export const addToCartOutputSchema = cartDtoSchema;

// 4. view_cart
export const viewCartInputSchema = z.object({}).strict();
export const viewCartOutputSchema = cartDtoSchema;

// 5. preview_order
export const previewOrderInputSchema = z
  .object({
    deliveryAddress: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe("Optional delivery address text for the order snapshot."),
    expectedCartVersion: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("Optional optimistic concurrency guard matching the latest cartVersion."),
    constraints: constraintPatchSchema
      .optional()
      .describe(
        "Optional order-level narrowing constraints to apply and persist before previewing.",
      ),
  })
  .strict();
export const previewOrderOutputSchema = orderPreviewResponseSchema;

// 6. place_order (NO bypass/override flags permitted)
export const placeOrderToolInputSchema = z
  .object({
    confirmation_id: z
      .string()
      .uuid("Expected a valid confirmation_id UUID.")
      .describe(
        "Server-issued single-use confirmation_id returned by preview_order (or the round-2 confirmation_id returned by an ADDITIONAL_CONFIRMATION_REQUIRED challenge).",
      ),
  })
  .strict();

export const placeOrderToolOutputSchema = z.object({
  status: z.enum(["ORDER_CREATED", "ADDITIONAL_CONFIRMATION_REQUIRED"]),
  orderCreated: z.boolean(),
  requiresUserApproval: z.boolean(),
  confirmation_id: z.string().uuid().optional(),
  round: z.union([z.literal(1), z.literal(2)]).optional(),
  expiresAt: z.string().datetime().optional(),
  totalInr: z.number().int().nonnegative().optional(),
  defaultBudgetInr: z.number().int().positive().optional(),
  reasons: z.array(z.string()).optional(),
  requiredNextAction: z.string(),
  order: orderDtoSchema.optional(),
});
export type PlaceOrderToolOutput = z.infer<typeof placeOrderToolOutputSchema>;

// 7. track_order
export const trackOrderInputSchema = z
  .object({
    order_id: z
      .string()
      .uuid("Expected a valid order UUID.")
      .describe("Order UUID returned by place_order."),
  })
  .strict();
export const trackOrderOutputSchema = orderTrackingDtoSchema;

// 8. cancel_order
export const cancelOrderInputSchema = z
  .object({
    order_id: z
      .string()
      .uuid("Expected a valid order UUID.")
      .describe("Order UUID to cancel (permitted during PLACED or ACCEPTED)."),
  })
  .strict();
export const cancelOrderOutputSchema = orderDtoSchema;
