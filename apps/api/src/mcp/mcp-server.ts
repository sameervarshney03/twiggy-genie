import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type AuthIdentity } from "../auth/types.js";
import { type CartService } from "../commerce/cart-service.js";
import { type CatalogueService } from "../commerce/catalogue-service.js";
import { type CheckoutOrderService } from "../commerce/checkout-order-service.js";
import { HttpError } from "../middleware/error-handler.js";
import { formatToolError, formatToolSuccess } from "./mcp-errors.js";
import {
  addToCartInputSchema,
  addToCartOutputSchema,
  cancelOrderInputSchema,
  cancelOrderOutputSchema,
  getMenuInputSchema,
  getMenuOutputSchema,
  placeOrderToolInputSchema,
  placeOrderToolOutputSchema,
  previewOrderInputSchema,
  previewOrderOutputSchema,
  searchRestaurantsInputSchema,
  searchRestaurantsOutputSchema,
  trackOrderInputSchema,
  trackOrderOutputSchema,
  viewCartInputSchema,
  viewCartOutputSchema,
  type PlaceOrderToolOutput,
} from "./mcp-schemas.js";

export interface TwiggyMcpDependencies {
  auth: AuthIdentity;
  catalogueService: CatalogueService;
  cartService: CartService;
  checkoutOrderService: CheckoutOrderService;
}

function validateRanges(args: {
  minPrice?: number;
  maxPrice?: number;
  minSpice?: number;
  maxSpice?: number;
}): void {
  if (args.minPrice !== undefined && args.maxPrice !== undefined && args.minPrice > args.maxPrice) {
    throw new HttpError(400, "VALIDATION_ERROR", "minPrice cannot be greater than maxPrice.");
  }
  if (args.minSpice !== undefined && args.maxSpice !== undefined && args.minSpice > args.maxSpice) {
    throw new HttpError(400, "VALIDATION_ERROR", "minSpice cannot be greater than maxSpice.");
  }
}

async function runTool(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    return formatToolError(err);
  }
}

/**
 * Instantiates a fresh, stateless MCP server bound strictly to one verified
 * request-scoped `auth.userId`. Exposes exactly the 8 mandated tool names
 * backed by the existing Phase 2B/2C commerce services.
 */
export function createTwiggyMcpServer(deps: TwiggyMcpDependencies): McpServer {
  const { auth, catalogueService, cartService, checkoutOrderService } = deps;
  const userId = auth.userId;

  const server = new McpServer(
    {
      name: "twiggy-genie-mcp",
      version: "0.1.0",
    },
    {
      capabilities: {
        tools: {},
      },
      maxToolInputElements: 200,
    },
  );

  // 1. search_restaurants
  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants",
      description:
        "Search open restaurants in the authenticated user's delivery city using deterministic same-dish constraint matching. Always enforces profile diet and allergen restrictions. Read-only: does not persist constraints to the cart. Never exposes untrusted raw restaurant descriptions.",
      inputSchema: searchRestaurantsInputSchema,
      outputSchema: searchRestaurantsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        validateRanges(args);
        const result = await catalogueService.searchRestaurants(userId, {
          ...args,
          quantity: args.quantity ?? 1,
          sortBy: args.sortBy ?? "relevance",
          limit: args.limit ?? 20,
          offset: args.offset ?? 0,
        });

        const summary =
          result.results.length === 0
            ? `No matching restaurants found in ${result.city}.${result.noMatch ? ` Reasons: ${result.noMatch.reasons.join(" ")}` : ""}`
            : `Found ${result.pagination.total} matching restaurant(s) in ${result.city} (showing ${result.results.length}). Top match: ${result.results[0]!.name} (${result.results[0]!.id}).`;

        return formatToolSuccess(summary, result as unknown as Record<string, unknown>);
      }),
  );

  // 2. get_menu
  server.registerTool(
    "get_menu",
    {
      title: "Get Restaurant Menu",
      description:
        "Retrieve a restaurant's menu filtered by the authenticated user's diet, allergens, and optional request filters. Preserves official dish IDs and spice_level=0 values. Closed or out-of-city restaurants remain visibly non-orderable. Read-only.",
      inputSchema: getMenuInputSchema,
      outputSchema: getMenuOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        validateRanges(args);
        const { restaurant_id, ...filters } = args;
        const result = await catalogueService.getRestaurantMenu(userId, restaurant_id, {
          ...filters,
          quantity: filters.quantity ?? 1,
          sortBy: filters.sortBy ?? "relevance",
          limit: filters.limit ?? 20,
          offset: filters.offset ?? 0,
        });

        const summary = `${result.restaurant.name} (${result.restaurant.id}, ${result.restaurant.availabilityStatus}): ${result.restaurant.orderableItemCount} orderable item(s), showing ${result.items.length} of ${result.pagination.total}.`;
        return formatToolSuccess(summary, result as unknown as Record<string, unknown>);
      }),
  );

  // 3. add_to_cart
  server.registerTool(
    "add_to_cart",
    {
      title: "Modify Shopping Cart",
      description:
        "Mutate the authenticated user's persistent single-restaurant cart. Supports mode='add' (default: add/increment dish_id), mode='set' (set absolute quantity), mode='replace' (atomically swap replaceDishId with eligible dish_id), mode='remove' (remove dish_id), and mode='clear' (explicitly empty cart). Attach any extra user-stated constraints (allergens, diet, maxTotalInr, maxEtaMinutes, spice) here so they persist through checkout. Every mutation bumps cartVersion and invalidates pending previews. Never clears a cart on restaurant conflict.",
      inputSchema: addToCartInputSchema,
      outputSchema: addToCartOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        const mode = args.mode ?? "add";

        let cart;
        if (mode === "clear") {
          cart = await cartService.clearCart(userId, args.expectedCartVersion);
        } else if (mode === "remove") {
          if (!args.dish_id) {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              "dish_id is required when mode is 'remove'.",
            );
          }
          cart = await cartService.removeItem(userId, args.dish_id, args.expectedCartVersion);
        } else if (mode === "replace") {
          if (!args.dish_id || !args.replaceDishId) {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              "Both dish_id (replacement) and replaceDishId (existing item) are required when mode is 'replace'.",
            );
          }
          cart = await cartService.addOrSetItem(userId, {
            dishId: args.dish_id,
            quantity: args.quantity ?? 1,
            mode: "set",
            replaceDishId: args.replaceDishId,
            expectedCartVersion: args.expectedCartVersion,
            constraints: args.constraints,
          });
        } else {
          if (!args.dish_id) {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              `dish_id is required when mode is '${mode}'.`,
            );
          }
          if (mode === "set" && args.quantity === undefined) {
            throw new HttpError(
              400,
              "VALIDATION_ERROR",
              "quantity is required when mode is 'set'.",
            );
          }
          cart = await cartService.addOrSetItem(userId, {
            dishId: args.dish_id,
            quantity: args.quantity ?? 1,
            mode,
            expectedCartVersion: args.expectedCartVersion,
            constraints: args.constraints,
          });
        }

        const summary =
          cart.items.length === 0
            ? `Cart is empty (cartVersion=${cart.cartVersion}).`
            : `Cart updated (cartVersion=${cart.cartVersion}): ${cart.itemCount} item(s) from ${cart.restaurant?.name ?? "unknown"}, total INR ${cart.totalInr}.`;

        return formatToolSuccess(summary, cart as unknown as Record<string, unknown>);
      }),
  );

  // 4. view_cart
  server.registerTool(
    "view_cart",
    {
      title: "View Shopping Cart",
      description:
        "Retrieve only the authenticated user's active cart including items, authoritative prices, total INR, ETA, cartVersion, active order constraints, and budget/high-value warnings. Read-only.",
      inputSchema: viewCartInputSchema,
      outputSchema: viewCartOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () =>
      runTool(async () => {
        const cart = await cartService.getCart(userId);
        const summary =
          cart.items.length === 0
            ? `Cart is empty (cartVersion=${cart.cartVersion}).`
            : `Cart (cartVersion=${cart.cartVersion}): ${cart.itemCount} item(s) from ${cart.restaurant?.name ?? "unknown"}, total INR ${cart.totalInr}, ETA ${cart.eta?.etaMinutes ?? "?"} min.`;
        return formatToolSuccess(summary, cart as unknown as Record<string, unknown>);
      }),
  );

  // 5. preview_order
  server.registerTool(
    "preview_order",
    {
      title: "Preview Order",
      description:
        "Revalidate the authenticated user's cart against diet, allergen, city, availability, and budget rules, and issue an expiring, single-use, user-bound confirmation_id (invalidating prior pending previews). Does NOT place an order. Present the preview to the user and wait for explicit human approval before calling place_order.",
      inputSchema: previewOrderInputSchema,
      outputSchema: previewOrderOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        const preview = await checkoutOrderService.previewOrder(userId, args);
        const summary = `Order preview created (round ${preview.round}, expires ${preview.expiresAt}): ${preview.restaurant.name}, total INR ${preview.totalInr}, ETA ${preview.eta.etaMinutes} min. confirmation_id=${preview.confirmation_id}. Next action: ${preview.requiredNextAction}. Wait for explicit user approval before calling place_order.`;
        return formatToolSuccess(summary, preview as unknown as Record<string, unknown>);
      }),
  );

  // 6. place_order
  server.registerTool(
    "place_order",
    {
      title: "Place Order",
      description:
        "Execute transactional order placement using a valid, unexpired confirmation_id from preview_order. For orders strictly above INR 2000 or above the default profile budget, the first call returns status='ADDITIONAL_CONFIRMATION_REQUIRED' with a NEW round-2 confirmation_id and orderCreated=false. NEVER automatically retry place_order — you MUST show the challenge reasons to the human and collect a fresh explicit approval turn before calling place_order again with the round-2 confirmation_id.",
      inputSchema: placeOrderToolInputSchema,
      outputSchema: placeOrderToolOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        const outcome = await checkoutOrderService.placeOrder(userId, args.confirmation_id);

        if (outcome.kind === "ADDITIONAL_CONFIRMATION_REQUIRED") {
          const payload: PlaceOrderToolOutput = {
            status: "ADDITIONAL_CONFIRMATION_REQUIRED",
            orderCreated: false,
            requiresUserApproval: true,
            confirmation_id: outcome.challenge.confirmation_id,
            round: outcome.challenge.round,
            expiresAt: outcome.challenge.expiresAt,
            totalInr: outcome.challenge.totalInr,
            defaultBudgetInr: outcome.challenge.defaultBudgetInr,
            reasons: outcome.challenge.reasons,
            requiredNextAction: outcome.challenge.requiredNextAction,
          };
          const summary = `Additional user approval required before placing order (no order created). Reasons: ${outcome.challenge.reasons.join(" ")} Ask the user to explicitly confirm this round-2 challenge using confirmation_id=${outcome.challenge.confirmation_id}. Do NOT retry automatically.`;
          return formatToolSuccess(summary, payload as unknown as Record<string, unknown>);
        }

        const payload: PlaceOrderToolOutput = {
          status: "ORDER_CREATED",
          orderCreated: true,
          requiresUserApproval: false,
          totalInr: outcome.order.totalAmountInr,
          requiredNextAction: "NONE",
          order: outcome.order,
        };
        const summary = `Order placed: ${outcome.order.id} at ${outcome.order.restaurant.name}, status ${outcome.order.status}, total INR ${outcome.order.totalAmountInr}, ETA ${outcome.order.etaMinutes} min.`;
        return formatToolSuccess(summary, payload as unknown as Record<string, unknown>);
      }),
  );

  // 7. track_order
  server.registerTool(
    "track_order",
    {
      title: "Track Order",
      description:
        "Retrieve live simulated lifecycle status and timeline for an order owned by the authenticated user. Accelerated demo timings are separate from predicted delivery ETA. Read-only.",
      inputSchema: trackOrderInputSchema,
      outputSchema: trackOrderOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        const tracking = await checkoutOrderService.trackOrder(userId, args.order_id);
        const summary = `Order ${tracking.orderId} at ${tracking.restaurantName}: status ${tracking.status}, canCancel=${tracking.canCancel}, predicted ETA ${tracking.etaMinutes} min (elapsed ${tracking.elapsedSeconds}s).`;
        return formatToolSuccess(summary, tracking as unknown as Record<string, unknown>);
      }),
  );

  // 8. cancel_order
  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description:
        "Cancel an order owned by the authenticated user if it is still in PLACED or ACCEPTED status. Idempotent if already cancelled; rejects PREPARING, OUT_FOR_DELIVERY, or DELIVERED orders.",
      inputSchema: cancelOrderInputSchema,
      outputSchema: cancelOrderOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        const order = await checkoutOrderService.cancelOrder(userId, args.order_id);
        const summary = `Order ${order.id} is now ${order.status}.`;
        return formatToolSuccess(summary, order as unknown as Record<string, unknown>);
      }),
  );

  return server;
}
