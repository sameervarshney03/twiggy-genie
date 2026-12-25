import {
  and,
  cartItems,
  carts,
  desc,
  eq,
  inArray,
  orderConfirmations,
  orderItems,
  orders,
  restaurants,
  sql,
  type TwiggyDb,
} from "@twiggy/db";
import {
  ALLERGEN_SAFETY_DISCLAIMER,
  HIGH_VALUE_ORDER_THRESHOLD_INR,
  combineAllergens,
  evaluateDishEligibility,
  intersectDiets,
  type CartItemDto,
  type DatasetCity,
  type DatasetCuisine,
  type DishVegType,
  type EtaLocationSource,
  type GeoPoint,
  type OrderDto,
  type OrderHistoryQuery,
  type OrderItemSnapshotDto,
  type OrderPreviewResponse,
  type OrderStatus,
  type OrderTrackingDto,
  type PreviewOrderInput,
} from "@twiggy/shared";
import { HttpError } from "../middleware/error-handler.js";
import { type CatalogueRepository } from "./catalogue-repository.js";
import {
  computeCanonicalSnapshotDigest,
  computeCartEta,
  mergeActiveConstraints,
  parseStoredConstraints,
  type CanonicalOrderSnapshot,
} from "./constraints.js";
import {
  DEFAULT_LIFECYCLE_TIMINGS,
  buildLifecycleTimeline,
  canCancelOrderStatus,
  isTerminalOrderStatus,
  reconcileOrderStatus,
  type OrderLifecycleTimings,
} from "./order-lifecycle.js";

export interface AdditionalConfirmationChallenge {
  confirmation_id: string;
  round: 2;
  expiresAt: string;
  totalInr: number;
  defaultBudgetInr: number;
  reasons: string[];
  requiredNextAction: OrderPreviewResponse["requiredNextAction"];
}

export type PlaceOrderOutcome =
  | { kind: "ORDER_CREATED"; order: OrderDto }
  | { kind: "ADDITIONAL_CONFIRMATION_REQUIRED"; challenge: AdditionalConfirmationChallenge };

export interface CheckoutOrderService {
  previewOrder(userId: string, input: PreviewOrderInput): Promise<OrderPreviewResponse>;
  placeOrder(userId: string, confirmationId: string): Promise<PlaceOrderOutcome>;
  listOrders(
    userId: string,
    query: OrderHistoryQuery,
  ): Promise<{
    orders: OrderDto[];
    pagination: { total: number; limit: number; offset: number; hasMore: boolean };
  }>;
  getOrderById(userId: string, orderId: string): Promise<OrderDto>;
  trackOrder(userId: string, orderId: string): Promise<OrderTrackingDto>;
  cancelOrder(userId: string, orderId: string): Promise<OrderDto>;
}

/**
 * Transactional checkout, two-round confirmation, order history, lifecycle
 * reconciliation, and cancellation service.
 *
 * Global lock order:
 *   user_profiles -> carts -> order_confirmations -> restaurants -> dishes -> orders
 *
 * TRUST BOUNDARY NOTE:
 * This server enforces valid confirmation state, expiry, snapshot binding, and
 * separate round-2 challenges. Actual affirmative human consent MUST be collected
 * by the Genie agent / external MCP client on each round.
 */
export function createCheckoutOrderService(params: {
  db: TwiggyDb;
  catalogueRepo: CatalogueRepository;
  deliverySpeedKmph: number;
  confirmationTtlSeconds: number;
  lifecycleTimings?: OrderLifecycleTimings;
  now?: () => Date;
}): CheckoutOrderService {
  const {
    db,
    catalogueRepo,
    deliverySpeedKmph,
    confirmationTtlSeconds,
    lifecycleTimings = DEFAULT_LIFECYCLE_TIMINGS,
    now = () => new Date(),
  } = params;

  type Tx = Parameters<Parameters<TwiggyDb["transaction"]>[0]>[0];

  function determineNextAction(params: {
    round: 1 | 2;
    requiresHighValue: boolean;
    requiresBudget: boolean;
  }): OrderPreviewResponse["requiredNextAction"] {
    if (params.round === 2 || (!params.requiresHighValue && !params.requiresBudget)) {
      return "CONFIRM_AND_PLACE_ORDER";
    }
    if (params.requiresHighValue && params.requiresBudget) {
      return "HIGH_VALUE_AND_BUDGET_RECONFIRMATION_REQUIRED";
    }
    if (params.requiresHighValue) {
      return "HIGH_VALUE_RECONFIRMATION_REQUIRED";
    }
    return "DEFAULT_BUDGET_RECONFIRMATION_REQUIRED";
  }

  async function lockCompleteProfile(tx: Tx, userId: string) {
    const res = await tx.execute<{
      user_id: string;
      city: string;
      address: string | null;
      lat: number | null;
      lng: number | null;
      diet: string;
      allergens: string[];
      default_budget_inr: number;
    }>(sql`
      SELECT user_id, city, address, lat, lng, diet, allergens, default_budget_inr
      FROM user_profiles
      WHERE user_id = ${userId}
      FOR SHARE
    `);
    const row = res.rows[0];
    if (!row || !row.city || !row.diet || !row.default_budget_inr) {
      throw new HttpError(
        400,
        "PROFILE_INCOMPLETE",
        "Complete your profile before previewing or placing an order.",
      );
    }
    return {
      userId: row.user_id,
      city: row.city as DatasetCity,
      address: row.address,
      lat: row.lat,
      lng: row.lng,
      diet: row.diet as "veg" | "jain" | "eggetarian" | "nonveg",
      allergens: row.allergens ?? [],
      defaultBudgetInr: row.default_budget_inr,
    };
  }

  async function resolveLocation(profile: {
    city: DatasetCity;
    lat: number | null;
    lng: number | null;
  }): Promise<{ coords: GeoPoint; locationSource: EtaLocationSource }> {
    if (profile.lat !== null && profile.lng !== null) {
      return {
        coords: { lat: profile.lat, lng: profile.lng },
        locationSource: "profile_coordinates",
      };
    }
    const centroid = await catalogueRepo.getCityCentroid(profile.city);
    return { coords: centroid, locationSource: "city_centroid" };
  }

  async function buildValidatedCartSnapshot(params: {
    tx: Tx;
    profile: Awaited<ReturnType<typeof lockCompleteProfile>>;
    cartId: string;
    cartVersion: number;
    restaurantId: string | null;
    activeConstraintsRaw: unknown;
    deliveryAddressOverride?: string;
  }) {
    const { tx, profile, cartId, cartVersion, restaurantId } = params;
    if (!restaurantId) {
      throw new HttpError(
        400,
        "CART_EMPTY",
        "Cannot preview or place an order with an empty cart.",
      );
    }

    const activeConstraints = parseStoredConstraints(params.activeConstraintsRaw);
    const effectiveDiet = intersectDiets(profile.diet, activeConstraints.requestedDiet);
    const combinedAllergens = combineAllergens(
      profile.allergens,
      activeConstraints.requestedAllergens,
    );

    const restRows = await tx.execute<{
      id: string;
      name: string;
      city: string;
      cuisine: string;
      lat: number;
      lng: number;
      is_open: boolean;
    }>(sql`
      SELECT id, name, city, cuisine, lat, lng, is_open
      FROM restaurants
      WHERE id = ${restaurantId}
      FOR SHARE
    `);
    const rest = restRows.rows[0];
    if (!rest) {
      throw new HttpError(404, "RESTAURANT_NOT_FOUND", `Restaurant not found: ${restaurantId}`);
    }
    if (!rest.is_open) {
      throw new HttpError(
        409,
        "RESTAURANT_CLOSED",
        `${rest.name} is currently closed and cannot accept orders.`,
      );
    }
    if (rest.city.toLowerCase() !== profile.city.toLowerCase()) {
      throw new HttpError(
        409,
        "OUTSIDE_DELIVERY_CITY",
        `${rest.name} is outside your delivery city (${profile.city}).`,
      );
    }

    const itemRows = await tx
      .select({
        dishId: cartItems.dishId,
        quantity: cartItems.quantity,
      })
      .from(cartItems)
      .where(eq(cartItems.cartId, cartId));

    if (itemRows.length === 0) {
      throw new HttpError(
        400,
        "CART_EMPTY",
        "Cannot preview or place an order with an empty cart.",
      );
    }

    const sortedDishIds = itemRows.map((i) => i.dishId).sort();
    const qtyByDishId = new Map(itemRows.map((i) => [i.dishId, i.quantity]));

    // Lock dishes in deterministic ID order to avoid deadlocks.
    const lockedDishRows = await tx.execute<{
      id: string;
      restaurant_id: string;
      name: string;
      veg_type: string;
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
      price_inr: number;
      prep_minutes: number;
      rating: number;
    }>(sql`
      SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_inr, prep_minutes, rating
      FROM dishes
      WHERE id IN (${sql.join(
        sortedDishIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      ORDER BY id ASC
      FOR SHARE
    `);

    if (lockedDishRows.rows.length !== sortedDishIds.length) {
      throw new HttpError(
        409,
        "DISH_NOT_FOUND",
        "One or more cart dishes are no longer available.",
      );
    }

    const location = await resolveLocation(profile);
    const eta = computeCartEta({
      prepMinutesList: lockedDishRows.rows.map((d) => d.prep_minutes),
      restaurantCoords: { lat: rest.lat, lng: rest.lng },
      userCoords: location.coords,
      locationSource: location.locationSource,
      deliverySpeedKmph,
    });

    const items: CartItemDto[] = [];
    for (const dish of lockedDishRows.rows) {
      if (dish.restaurant_id !== rest.id) {
        throw new HttpError(
          409,
          "RESTAURANT_CONFLICT",
          `Cart item ${dish.id} does not belong to restaurant ${rest.id}.`,
        );
      }
      const quantity = qtyByDishId.get(dish.id) ?? 0;
      const eligibility = evaluateDishEligibility({
        userCity: profile.city,
        profileDiet: profile.diet,
        profileAllergens: profile.allergens,
        defaultBudgetInr: profile.defaultBudgetInr,
        restaurantCity: rest.city,
        restaurantIsOpen: rest.is_open,
        dishName: dish.name,
        dishVegType: dish.veg_type,
        dishJainFriendly: dish.jain_friendly,
        dishAllergens: dish.allergens,
        dishPriceInr: dish.price_inr,
        dishSpiceLevel: dish.spice_level,
        dishRating: dish.rating,
        dishEtaMinutes: eta.etaMinutes,
        requestedDiet: activeConstraints.requestedDiet,
        requestedAllergens: activeConstraints.requestedAllergens,
        constraints: {
          maxPriceInr: activeConstraints.maxPriceInr,
          minSpice: activeConstraints.minSpice,
          maxSpice: activeConstraints.maxSpice,
          maxEtaMinutes: activeConstraints.maxEtaMinutes,
          quantity,
        },
      });

      if (!eligibility.allowed) {
        const primary = eligibility.hardFailures[0] ?? "DIET_CONFLICT";
        throw new HttpError(
          409,
          primary,
          `Dish ${dish.id} (${dish.name}) failed revalidation: ${eligibility.hardFailures.join(", ")}.`,
        );
      }

      items.push({
        dishId: dish.id,
        name: dish.name,
        vegType: dish.veg_type as DishVegType,
        jainFriendly: dish.jain_friendly,
        spiceLevel: dish.spice_level,
        declaredAllergens: [...dish.allergens],
        unitPriceInr: dish.price_inr,
        quantity,
        lineSubtotalInr: dish.price_inr * quantity,
        prepMinutes: dish.prep_minutes,
        rating: dish.rating,
      });
    }

    const totalInr = items.reduce((sum, i) => sum + i.lineSubtotalInr, 0);

    // Explicit hard spending caps block preview AND checkout unconditionally.
    if (activeConstraints.maxTotalInr !== undefined) {
      const violates = activeConstraints.strictMaxTotal
        ? totalInr >= activeConstraints.maxTotalInr
        : totalInr > activeConstraints.maxTotalInr;
      if (violates) {
        throw new HttpError(
          409,
          "EXPLICIT_BUDGET_EXCEEDED",
          `Order total (INR ${totalInr}) exceeds explicit spending cap (INR ${activeConstraints.maxTotalInr}). Revise your active constraint and re-preview.`,
        );
      }
    }

    const deliveryAddress =
      params.deliveryAddressOverride ??
      profile.address ??
      `${profile.city} (city centroid estimate)`;

    const requiresHighValueConfirmation = totalInr > HIGH_VALUE_ORDER_THRESHOLD_INR;
    const requiresDefaultBudgetConfirmation = totalInr > profile.defaultBudgetInr;

    const snapshot: CanonicalOrderSnapshot = {
      userId: profile.userId,
      cartId,
      cartVersion,
      restaurantId: rest.id,
      restaurantCity: rest.city,
      deliveryAddress,
      effectiveDiet,
      combinedAllergens,
      activeConstraints,
      items: items.map((i) => ({
        dishId: i.dishId,
        name: i.name,
        quantity: i.quantity,
        unitPriceInr: i.unitPriceInr,
        vegType: i.vegType,
        jainFriendly: i.jainFriendly,
        allergens: i.declaredAllergens,
      })),
      totalAmountInr: totalInr,
      etaMinutes: eta.etaMinutes,
    };

    return {
      restaurant: {
        id: rest.id,
        name: rest.name,
        city: rest.city as DatasetCity,
        cuisine: rest.cuisine as DatasetCuisine,
        isOpen: rest.is_open,
      },
      deliveryAddress,
      items,
      totalInr,
      eta,
      requiresHighValueConfirmation,
      requiresDefaultBudgetConfirmation,
      activeConstraints,
      effectiveDiet,
      combinedAllergens,
      snapshot,
      snapshotDigest: computeCanonicalSnapshotDigest(snapshot),
    };
  }

  async function hydrateOrders(
    tx: Tx,
    orderRows: Array<typeof orders.$inferSelect>,
    currentNow: Date,
  ): Promise<OrderDto[]> {
    if (orderRows.length === 0) {
      return [];
    }

    const orderIds = orderRows.map((o) => o.id);
    const restIds = [...new Set(orderRows.map((o) => o.restaurantId))];

    const [restRows, itemRows] = await Promise.all([
      tx
        .select({
          id: restaurants.id,
          name: restaurants.name,
          city: restaurants.city,
          cuisine: restaurants.cuisine,
        })
        .from(restaurants)
        .where(inArray(restaurants.id, restIds)),
      tx.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)),
    ]);

    const restById = new Map(restRows.map((r) => [r.id, r]));
    const itemsByOrderId = new Map<string, OrderItemSnapshotDto[]>();
    for (const item of itemRows) {
      let arr = itemsByOrderId.get(item.orderId);
      if (!arr) {
        arr = [];
        itemsByOrderId.set(item.orderId, arr);
      }
      arr.push({
        dishId: item.dishId,
        name: item.dishNameSnapshot,
        unitPriceInr: item.unitPriceInrSnapshot,
        quantity: item.quantity,
        lineSubtotalInr: item.unitPriceInrSnapshot * item.quantity,
        vegType: item.vegTypeSnapshot as DishVegType,
        jainFriendly: item.jainFriendlySnapshot,
        allergens: [...item.allergensSnapshot],
      });
    }

    const results: OrderDto[] = [];
    for (const row of orderRows) {
      const reconciled = reconcileOrderStatus(
        row.status as OrderStatus,
        row.createdAt,
        currentNow,
        lifecycleTimings,
      );
      if (reconciled !== row.status) {
        await tx
          .update(orders)
          .set({ status: reconciled, updatedAt: currentNow })
          .where(eq(orders.id, row.id));
      }

      const rest = restById.get(row.restaurantId);
      const snapshotItems = (itemsByOrderId.get(row.id) ?? []).sort((a, b) =>
        a.dishId.localeCompare(b.dishId),
      );

      results.push({
        id: row.id,
        status: reconciled,
        restaurant: {
          id: row.restaurantId,
          name: rest?.name ?? row.restaurantId,
          city: (rest?.city ?? "Bengaluru") as DatasetCity,
          cuisine: (rest?.cuisine ?? "South Indian") as DatasetCuisine,
        },
        items: snapshotItems,
        totalAmountInr: row.totalAmountInr,
        deliveryAddress: row.deliveryAddress,
        etaMinutes: row.etaMinutes,
        canCancel: canCancelOrderStatus(reconciled),
        createdAt: row.createdAt.toISOString(),
        updatedAt: (reconciled !== row.status ? currentNow : row.updatedAt).toISOString(),
        cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
      });
    }
    return results;
  }

  return {
    async previewOrder(userId: string, input: PreviewOrderInput): Promise<OrderPreviewResponse> {
      return db.transaction(async (tx) => {
        const profile = await lockCompleteProfile(tx, userId);
        const cartRes = await tx.execute<{
          id: string;
          cart_version: number;
          restaurant_id: string | null;
          active_constraints: unknown;
        }>(sql`
          SELECT id, cart_version, restaurant_id, active_constraints
          FROM carts
          WHERE user_id = ${userId}
          FOR UPDATE
        `);
        const cartRow = cartRes.rows[0];
        if (!cartRow || !cartRow.restaurant_id) {
          throw new HttpError(400, "CART_EMPTY", "Your cart is empty.");
        }
        if (
          input.expectedCartVersion !== undefined &&
          cartRow.cart_version !== input.expectedCartVersion
        ) {
          throw new HttpError(
            409,
            "CART_VERSION_CONFLICT",
            `Cart version mismatch: expected ${input.expectedCartVersion}, current is ${cartRow.cart_version}.`,
          );
        }

        const nextConstraints = input.constraints
          ? mergeActiveConstraints(cartRow.active_constraints, input.constraints, profile.diet)
          : parseStoredConstraints(cartRow.active_constraints);

        const validated = await buildValidatedCartSnapshot({
          tx,
          profile,
          cartId: cartRow.id,
          cartVersion: cartRow.cart_version,
          restaurantId: cartRow.restaurant_id,
          activeConstraintsRaw: nextConstraints,
          deliveryAddressOverride: input.deliveryAddress,
        });

        const currentNow = now();
        if (input.constraints) {
          await tx
            .update(carts)
            .set({
              activeConstraints: nextConstraints as Record<string, unknown>,
              updatedAt: currentNow,
            })
            .where(eq(carts.id, cartRow.id));
        }

        // Invalidate superseded pending previews for this cart.
        await tx
          .update(orderConfirmations)
          .set({ status: "INVALIDATED", invalidatedAt: currentNow })
          .where(
            and(
              eq(orderConfirmations.cartId, cartRow.id),
              eq(orderConfirmations.status, "PENDING"),
            ),
          );

        const expiresAt = new Date(currentNow.getTime() + confirmationTtlSeconds * 1000);
        const [inserted] = await tx
          .insert(orderConfirmations)
          .values({
            userId,
            cartId: cartRow.id,
            cartVersion: cartRow.cart_version,
            snapshotDigest: validated.snapshotDigest,
            snapshotJson: validated.snapshot as unknown as Record<string, unknown>,
            totalAmountInr: validated.totalInr,
            status: "PENDING",
            round: 1,
            requiresHighValueAck: validated.requiresHighValueConfirmation,
            requiresBudgetAck: validated.requiresDefaultBudgetConfirmation,
            expiresAt,
          })
          .returning({ id: orderConfirmations.id });

        if (!inserted) {
          throw new Error("Failed to create order confirmation.");
        }

        const warnings = [
          ...(validated.requiresDefaultBudgetConfirmation
            ? (["DEFAULT_BUDGET_EXCEEDED"] as const)
            : []),
          ...(validated.requiresHighValueConfirmation
            ? (["HIGH_VALUE_CONFIRMATION_REQUIRED"] as const)
            : []),
        ];

        return {
          confirmation_id: inserted.id,
          round: 1,
          expiresAt: expiresAt.toISOString(),
          cartVersion: cartRow.cart_version,
          restaurant: validated.restaurant,
          deliveryAddress: validated.deliveryAddress,
          items: validated.items,
          subtotalInr: validated.totalInr,
          totalInr: validated.totalInr,
          eta: validated.eta,
          budget: {
            subtotalInr: validated.totalInr,
            totalInr: validated.totalInr,
            defaultBudgetInr: profile.defaultBudgetInr,
            withinDefaultBudget: !validated.requiresDefaultBudgetConfirmation,
            withinExplicitBudget: true,
            requiresHighValueConfirmation: validated.requiresHighValueConfirmation,
            warnings: [...warnings],
          },
          requiresHighValueConfirmation: validated.requiresHighValueConfirmation,
          requiresDefaultBudgetConfirmation: validated.requiresDefaultBudgetConfirmation,
          requiredNextAction: determineNextAction({
            round: 1,
            requiresHighValue: validated.requiresHighValueConfirmation,
            requiresBudget: validated.requiresDefaultBudgetConfirmation,
          }),
          activeConstraints: validated.activeConstraints,
          effectiveDiet: validated.effectiveDiet,
          combinedAllergens: validated.combinedAllergens,
          safetyDisclaimer: ALLERGEN_SAFETY_DISCLAIMER,
        };
      });
    },

    async placeOrder(userId: string, confirmationId: string): Promise<PlaceOrderOutcome> {
      try {
        return await db.transaction(async (tx): Promise<PlaceOrderOutcome> => {
          const currentNow = now();

          // Consistent lock order: user_profiles -> carts -> order_confirmations -> restaurants -> dishes -> orders
          const profile = await lockCompleteProfile(tx, userId);

          const cartRes = await tx.execute<{
            id: string;
            cart_version: number;
            restaurant_id: string | null;
            active_constraints: unknown;
          }>(sql`
            SELECT id, cart_version, restaurant_id, active_constraints
            FROM carts
            WHERE user_id = ${userId}
            FOR UPDATE
          `);
          const cartRow = cartRes.rows[0];

          const confRes = await tx.execute<{
            id: string;
            user_id: string;
            cart_id: string;
            cart_version: number;
            snapshot_digest: string;
            snapshot_json: Record<string, unknown>;
            total_amount_inr: number;
            status: string;
            round: number;
            requires_high_value_ack: boolean;
            requires_budget_ack: boolean;
            expires_at: Date;
          }>(sql`
            SELECT id, user_id, cart_id, cart_version, snapshot_digest, snapshot_json,
                   total_amount_inr, status, round, requires_high_value_ack,
                   requires_budget_ack, expires_at
            FROM order_confirmations
            WHERE id = ${confirmationId} AND user_id = ${userId}
            FOR UPDATE
          `);
          const conf = confRes.rows[0];
          if (!conf) {
            // Same error for unknown or cross-user confirmation to prevent existence disclosure.
            throw new HttpError(404, "CONFIRMATION_NOT_FOUND", "Confirmation ID not found.");
          }

          if (conf.status === "CONSUMED") {
            throw new HttpError(
              409,
              "CONFIRMATION_ALREADY_CONSUMED",
              "This confirmation ID has already been used to place an order.",
            );
          }
          if (conf.status === "INVALIDATED") {
            throw new HttpError(
              409,
              "CONFIRMATION_INVALIDATED",
              "This confirmation ID has been invalidated. Request a fresh order preview.",
            );
          }
          if (
            conf.status === "EXPIRED" ||
            new Date(conf.expires_at).getTime() <= currentNow.getTime()
          ) {
            await tx
              .update(orderConfirmations)
              .set({ status: "EXPIRED" })
              .where(eq(orderConfirmations.id, conf.id));
            throw new HttpError(
              409,
              "CONFIRMATION_EXPIRED",
              "Confirmation ID has expired. Request a fresh order preview.",
            );
          }

          if (!cartRow || cartRow.id !== conf.cart_id) {
            throw new HttpError(
              409,
              "CART_VERSION_CONFLICT",
              "Cart does not match this confirmation. Request a fresh order preview.",
            );
          }
          if (cartRow.cart_version !== conf.cart_version) {
            await tx
              .update(orderConfirmations)
              .set({ status: "INVALIDATED", invalidatedAt: currentNow })
              .where(eq(orderConfirmations.id, conf.id));
            throw new HttpError(
              409,
              "CART_VERSION_CONFLICT",
              "Cart was modified after preview. Request a fresh order preview.",
            );
          }

          const deliveryAddressFromSnapshot =
            typeof conf.snapshot_json.deliveryAddress === "string"
              ? conf.snapshot_json.deliveryAddress
              : undefined;

          const validated = await buildValidatedCartSnapshot({
            tx,
            profile,
            cartId: cartRow.id,
            cartVersion: cartRow.cart_version,
            restaurantId: cartRow.restaurant_id,
            activeConstraintsRaw: cartRow.active_constraints,
            deliveryAddressOverride: deliveryAddressFromSnapshot,
          });

          if (
            validated.snapshotDigest !== conf.snapshot_digest ||
            validated.totalInr !== conf.total_amount_inr
          ) {
            await tx
              .update(orderConfirmations)
              .set({ status: "INVALIDATED", invalidatedAt: currentNow })
              .where(eq(orderConfirmations.id, conf.id));
            throw new HttpError(
              409,
              "SNAPSHOT_MISMATCH",
              "Catalogue prices, profile restrictions, or order details changed since preview. Request a fresh order preview.",
            );
          }

          // Server-enforced separate round-2 confirmation challenge for >INR 2,000 or >defaultBudget.
          const needsAdditionalRound =
            conf.round === 1 &&
            (validated.requiresHighValueConfirmation ||
              validated.requiresDefaultBudgetConfirmation);

          if (needsAdditionalRound) {
            await tx
              .update(orderConfirmations)
              .set({ status: "INVALIDATED", invalidatedAt: currentNow })
              .where(eq(orderConfirmations.id, conf.id));

            const expiresAt = new Date(currentNow.getTime() + confirmationTtlSeconds * 1000);
            const [round2] = await tx
              .insert(orderConfirmations)
              .values({
                userId,
                cartId: cartRow.id,
                cartVersion: cartRow.cart_version,
                snapshotDigest: validated.snapshotDigest,
                snapshotJson: validated.snapshot as unknown as Record<string, unknown>,
                totalAmountInr: validated.totalInr,
                status: "PENDING",
                round: 2,
                parentConfirmationId: conf.id,
                requiresHighValueAck: validated.requiresHighValueConfirmation,
                highValueConfirmedAt: validated.requiresHighValueConfirmation ? currentNow : null,
                requiresBudgetAck: validated.requiresDefaultBudgetConfirmation,
                budgetConfirmedAt: validated.requiresDefaultBudgetConfirmation ? currentNow : null,
                expiresAt,
              })
              .returning({ id: orderConfirmations.id });

            if (!round2) {
              throw new Error("Failed to issue round-2 confirmation challenge.");
            }

            const reasons: string[] = [];
            if (validated.requiresHighValueConfirmation) {
              reasons.push(
                `Order total (INR ${validated.totalInr}) exceeds the INR ${HIGH_VALUE_ORDER_THRESHOLD_INR} high-value confirmation threshold.`,
              );
            }
            if (validated.requiresDefaultBudgetConfirmation) {
              reasons.push(
                `Order total (INR ${validated.totalInr}) exceeds your default profile budget (INR ${profile.defaultBudgetInr}).`,
              );
            }

            return {
              kind: "ADDITIONAL_CONFIRMATION_REQUIRED",
              challenge: {
                confirmation_id: round2.id,
                round: 2,
                expiresAt: expiresAt.toISOString(),
                totalInr: validated.totalInr,
                defaultBudgetInr: profile.defaultBudgetInr,
                reasons,
                requiredNextAction: determineNextAction({
                  round: 1,
                  requiresHighValue: validated.requiresHighValueConfirmation,
                  requiresBudget: validated.requiresDefaultBudgetConfirmation,
                }),
              },
            };
          }

          // Final atomic checkout inside the same transaction:
          // 1. Mark confirmation consumed
          // 2. Insert order (UNIQUE confirmation_id protects against concurrent races)
          // 3. Insert immutable order_items snapshots
          // 4. Invalidate any other pending confirmations for this cart
          // 5. Clear cart items, reset restaurant/constraints, increment cart_version
          const consumed = await tx
            .update(orderConfirmations)
            .set({ status: "CONSUMED", consumedAt: currentNow })
            .where(
              and(
                eq(orderConfirmations.id, conf.id),
                eq(orderConfirmations.userId, userId),
                eq(orderConfirmations.status, "PENDING"),
              ),
            )
            .returning({ id: orderConfirmations.id });

          if (consumed.length === 0) {
            throw new HttpError(
              409,
              "CONFIRMATION_ALREADY_CONSUMED",
              "Confirmation ID could not be consumed.",
            );
          }

          const [createdOrder] = await tx
            .insert(orders)
            .values({
              userId,
              restaurantId: validated.restaurant.id,
              confirmationId: conf.id,
              status: "PLACED",
              totalAmountInr: validated.totalInr,
              deliveryAddress: validated.deliveryAddress,
              etaMinutes: validated.eta.etaMinutes,
              createdAt: currentNow,
              updatedAt: currentNow,
            })
            .returning();

          if (!createdOrder) {
            throw new Error("Failed to insert order row.");
          }

          await tx.insert(orderItems).values(
            validated.items.map((item) => ({
              orderId: createdOrder.id,
              dishId: item.dishId,
              dishNameSnapshot: item.name,
              unitPriceInrSnapshot: item.unitPriceInr,
              quantity: item.quantity,
              vegTypeSnapshot: item.vegType,
              jainFriendlySnapshot: item.jainFriendly,
              allergensSnapshot: item.declaredAllergens,
              createdAt: currentNow,
            })),
          );

          await tx
            .update(orderConfirmations)
            .set({ status: "INVALIDATED", invalidatedAt: currentNow })
            .where(
              and(
                eq(orderConfirmations.cartId, cartRow.id),
                eq(orderConfirmations.status, "PENDING"),
              ),
            );

          await tx.delete(cartItems).where(eq(cartItems.cartId, cartRow.id));
          await tx
            .update(carts)
            .set({
              restaurantId: null,
              activeConstraints: {},
              cartVersion: cartRow.cart_version + 1,
              updatedAt: currentNow,
            })
            .where(eq(carts.id, cartRow.id));

          const hydrated = await hydrateOrders(tx, [createdOrder], currentNow);
          return { kind: "ORDER_CREATED", order: hydrated[0]! };
        });
      } catch (err) {
        const pgCode =
          (err as { code?: string; cause?: { code?: string } })?.code ??
          (err as { cause?: { code?: string } })?.cause?.code;
        if (pgCode === "23505") {
          throw new HttpError(
            409,
            "CONFIRMATION_ALREADY_CONSUMED",
            "This confirmation ID has already been used to place an order.",
          );
        }
        throw err;
      }
    },

    async listOrders(userId: string, query: OrderHistoryQuery) {
      return db.transaction(async (tx) => {
        const currentNow = now();
        const countRes = await tx.execute<{ count: string }>(
          sql`SELECT COUNT(*)::text AS count FROM orders WHERE user_id = ${userId}`,
        );
        const total = Number(countRes.rows[0]?.count ?? "0");

        const rows = await tx
          .select()
          .from(orders)
          .where(eq(orders.userId, userId))
          .orderBy(desc(orders.createdAt), desc(orders.id))
          .limit(query.limit)
          .offset(query.offset);

        const hydrated = await hydrateOrders(tx, rows, currentNow);
        return {
          orders: hydrated,
          pagination: {
            total,
            limit: query.limit,
            offset: query.offset,
            hasMore: query.offset + hydrated.length < total,
          },
        };
      });
    },

    async getOrderById(userId: string, orderId: string): Promise<OrderDto> {
      return db.transaction(async (tx) => {
        const currentNow = now();
        const rows = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
          .limit(1);
        const row = rows[0];
        if (!row) {
          throw new HttpError(404, "ORDER_NOT_FOUND", `Order not found: ${orderId}`);
        }
        const hydrated = await hydrateOrders(tx, [row], currentNow);
        return hydrated[0]!;
      });
    },

    async trackOrder(userId: string, orderId: string): Promise<OrderTrackingDto> {
      return db.transaction(async (tx) => {
        const currentNow = now();
        const lockRes = await tx.execute<{ id: string }>(
          sql`SELECT id FROM orders WHERE id = ${orderId} AND user_id = ${userId} FOR UPDATE`,
        );
        if (!lockRes.rows[0]) {
          throw new HttpError(404, "ORDER_NOT_FOUND", `Order not found: ${orderId}`);
        }

        const rows = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
          .limit(1);
        const row = rows[0]!;
        const hydrated = (await hydrateOrders(tx, [row], currentNow))[0]!;
        const elapsedSeconds = Math.max(
          0,
          Math.floor((currentNow.getTime() - row.createdAt.getTime()) / 1000),
        );

        return {
          orderId: hydrated.id,
          status: hydrated.status,
          restaurantName: hydrated.restaurant.name,
          etaMinutes: hydrated.etaMinutes,
          elapsedSeconds,
          canCancel: hydrated.canCancel,
          isTerminal: isTerminalOrderStatus(hydrated.status),
          createdAt: hydrated.createdAt,
          updatedAt: hydrated.updatedAt,
          cancelledAt: hydrated.cancelledAt,
          timeline: buildLifecycleTimeline(hydrated.status, lifecycleTimings),
          simulationNotice:
            "Order status uses accelerated demo timings (0s/15s/30s/60s/90s), separate from predicted Haversine+prep delivery ETA.",
        };
      });
    },

    async cancelOrder(userId: string, orderId: string): Promise<OrderDto> {
      return db.transaction(async (tx) => {
        const currentNow = now();
        // Lock the order row so concurrent cancel + status advancement serialize cleanly.
        const lockRes = await tx.execute<{ id: string }>(
          sql`SELECT id FROM orders WHERE id = ${orderId} AND user_id = ${userId} FOR UPDATE`,
        );
        if (!lockRes.rows[0]) {
          throw new HttpError(404, "ORDER_NOT_FOUND", `Order not found: ${orderId}`);
        }

        const rows = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
          .limit(1);
        const row = rows[0]!;

        // Idempotent cancellation for already-cancelled orders (no duplicate side effects).
        if (row.status === "CANCELLED") {
          const hydrated = await hydrateOrders(tx, [row], currentNow);
          return hydrated[0]!;
        }

        // Reconcile current simulated status BEFORE deciding if cancellation is allowed.
        const currentStatus = reconcileOrderStatus(
          row.status as OrderStatus,
          row.createdAt,
          currentNow,
          lifecycleTimings,
        );

        if (!canCancelOrderStatus(currentStatus)) {
          if (currentStatus !== row.status) {
            await tx
              .update(orders)
              .set({ status: currentStatus, updatedAt: currentNow })
              .where(eq(orders.id, row.id));
          }
          throw new HttpError(
            409,
            "CANCELLATION_NOT_ALLOWED",
            `Order cannot be cancelled while in status ${currentStatus}. Cancellation is only permitted during PLACED or ACCEPTED.`,
          );
        }

        const [updated] = await tx
          .update(orders)
          .set({
            status: "CANCELLED",
            cancelledAt: currentNow,
            updatedAt: currentNow,
          })
          .where(eq(orders.id, row.id))
          .returning();

        const hydrated = await hydrateOrders(tx, [updated!], currentNow);
        return hydrated[0]!;
      });
    },
  };
}
