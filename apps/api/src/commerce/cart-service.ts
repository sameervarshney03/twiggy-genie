import {
  and,
  cartItems,
  carts,
  dishes,
  eq,
  orderConfirmations,
  restaurants,
  sql,
  type TwiggyDb,
} from "@twiggy/db";
import {
  HIGH_VALUE_ORDER_THRESHOLD_INR,
  MAX_CART_ITEM_QUANTITY,
  combineAllergens,
  evaluateDishEligibility,
  intersectDiets,
  type ActiveOrderConstraints,
  type AddCartItemInput,
  type CartDto,
  type CartItemDto,
  type DatasetCity,
  type DatasetCuisine,
  type DishVegType,
  type EtaLocationSource,
  type GeoPoint,
  type GuardrailReasonCode,
  type UpdateCartItemInput,
  type UserDiet,
} from "@twiggy/shared";
import { HttpError } from "../middleware/error-handler.js";
import { type CatalogueRepository } from "./catalogue-repository.js";
import { computeCartEta, mergeActiveConstraints, parseStoredConstraints } from "./constraints.js";

export interface CartService {
  getCart(userId: string): Promise<CartDto>;
  addOrSetItem(userId: string, input: AddCartItemInput): Promise<CartDto>;
  updateItem(userId: string, dishId: string, input: UpdateCartItemInput): Promise<CartDto>;
  removeItem(userId: string, dishId: string, expectedCartVersion?: number): Promise<CartDto>;
  clearCart(userId: string, expectedCartVersion?: number): Promise<CartDto>;
}

/**
 * Transactional, user-scoped shopping cart service.
 *
 * Global lock hierarchy (deadlock avoidance):
 *   user_profiles -> carts -> order_confirmations -> restaurants -> dishes
 *
 * Security invariants:
 * - Never trusts client prices, totals, owners, dietary tags, or availability.
 * - Never selects `restaurants.description`.
 * - Every mutation bumps `cart_version` and invalidates pending confirmations.
 * - Cross-restaurant additions return 409 RESTAURANT_CONFLICT without clearing cart.
 */
export function createCartService(params: {
  db: TwiggyDb;
  catalogueRepo: CatalogueRepository;
  deliverySpeedKmph: number;
  now?: () => Date;
}): CartService {
  const { db, catalogueRepo, deliverySpeedKmph, now = () => new Date() } = params;

  type Tx = Parameters<Parameters<TwiggyDb["transaction"]>[0]>[0];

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
        "Complete your profile (city, diet, defaultBudgetInr) before using the cart.",
      );
    }
    return {
      userId: row.user_id,
      city: row.city as DatasetCity,
      address: row.address,
      lat: row.lat,
      lng: row.lng,
      diet: row.diet as UserDiet,
      allergens: row.allergens ?? [],
      defaultBudgetInr: row.default_budget_inr,
    };
  }

  async function ensureAndLockCart(tx: Tx, userId: string) {
    // Atomic upsert avoids duplicate-cart race conditions under concurrent requests.
    await tx
      .insert(carts)
      .values({
        userId,
        restaurantId: null,
        cartVersion: 1,
        activeConstraints: {},
      })
      .onConflictDoNothing({ target: carts.userId });

    const res = await tx.execute<{
      id: string;
      user_id: string;
      restaurant_id: string | null;
      cart_version: number;
      active_constraints: unknown;
    }>(sql`
      SELECT id, user_id, restaurant_id, cart_version, active_constraints
      FROM carts
      WHERE user_id = ${userId}
      FOR UPDATE
    `);
    const row = res.rows[0];
    if (!row) {
      throw new Error("Failed to acquire locked cart row.");
    }
    return row;
  }

  function assertExpectedVersion(actualVersion: number, expectedVersion: number | undefined): void {
    if (expectedVersion !== undefined && actualVersion !== expectedVersion) {
      throw new HttpError(
        409,
        "CART_VERSION_CONFLICT",
        `Cart version mismatch: expected ${expectedVersion}, current is ${actualVersion}. Refresh cart and retry.`,
      );
    }
  }

  async function invalidatePendingConfirmations(tx: Tx, cartId: string, at: Date): Promise<void> {
    await tx
      .update(orderConfirmations)
      .set({
        status: "INVALIDATED",
        invalidatedAt: at,
      })
      .where(and(eq(orderConfirmations.cartId, cartId), eq(orderConfirmations.status, "PENDING")));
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

  async function loadDishWithRestaurantLocked(tx: Tx, dishId: string) {
    const rows = await tx
      .select({
        dish: {
          id: dishes.id,
          restaurantId: dishes.restaurantId,
          name: dishes.name,
          vegType: dishes.vegType,
          jainFriendly: dishes.jainFriendly,
          spiceLevel: dishes.spiceLevel,
          allergens: dishes.allergens,
          priceInr: dishes.priceInr,
          prepMinutes: dishes.prepMinutes,
          rating: dishes.rating,
        },
        restaurant: {
          id: restaurants.id,
          name: restaurants.name,
          city: restaurants.city,
          cuisine: restaurants.cuisine,
          lat: restaurants.lat,
          lng: restaurants.lng,
          openHours: restaurants.openHours,
          isOpen: restaurants.isOpen,
        },
      })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(dishes.id, dishId))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "DISH_NOT_FOUND", `Dish not found: ${dishId}`);
    }
    return row;
  }

  async function buildCartDto(
    tx: Tx,
    profile: Awaited<ReturnType<typeof lockCompleteProfile>>,
    cartRow: {
      id: string;
      cart_version: number;
      restaurant_id: string | null;
      active_constraints: unknown;
    } | null,
  ): Promise<CartDto> {
    const activeConstraints = parseStoredConstraints(cartRow?.active_constraints);
    const effectiveDiet = intersectDiets(profile.diet, activeConstraints.requestedDiet);
    const combinedAllergens = combineAllergens(
      profile.allergens,
      activeConstraints.requestedAllergens,
    );

    if (!cartRow || !cartRow.restaurant_id) {
      return {
        cartId: cartRow?.id ?? null,
        cartVersion: cartRow?.cart_version ?? 1,
        restaurant: null,
        items: [],
        itemCount: 0,
        subtotalInr: 0,
        totalInr: 0,
        eta: null,
        budget: {
          subtotalInr: 0,
          totalInr: 0,
          defaultBudgetInr: profile.defaultBudgetInr,
          withinDefaultBudget: true,
          withinExplicitBudget: true,
          requiresHighValueConfirmation: false,
          warnings: [],
        },
        activeConstraints,
        effectiveDiet,
        combinedAllergens,
      };
    }

    const rows = await tx
      .select({
        quantity: cartItems.quantity,
        dish: {
          id: dishes.id,
          name: dishes.name,
          vegType: dishes.vegType,
          jainFriendly: dishes.jainFriendly,
          spiceLevel: dishes.spiceLevel,
          allergens: dishes.allergens,
          priceInr: dishes.priceInr,
          prepMinutes: dishes.prepMinutes,
          rating: dishes.rating,
        },
        restaurant: {
          id: restaurants.id,
          name: restaurants.name,
          city: restaurants.city,
          cuisine: restaurants.cuisine,
          lat: restaurants.lat,
          lng: restaurants.lng,
          isOpen: restaurants.isOpen,
          openHours: restaurants.openHours,
        },
      })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(cartItems.cartId, cartRow.id));

    if (rows.length === 0) {
      return {
        cartId: cartRow.id,
        cartVersion: cartRow.cart_version,
        restaurant: null,
        items: [],
        itemCount: 0,
        subtotalInr: 0,
        totalInr: 0,
        eta: null,
        budget: {
          subtotalInr: 0,
          totalInr: 0,
          defaultBudgetInr: profile.defaultBudgetInr,
          withinDefaultBudget: true,
          withinExplicitBudget: true,
          requiresHighValueConfirmation: false,
          warnings: [],
        },
        activeConstraints,
        effectiveDiet,
        combinedAllergens,
      };
    }

    rows.sort((a, b) => a.dish.id.localeCompare(b.dish.id));
    const rest = rows[0]!.restaurant;
    const location = await resolveLocation(profile);

    const items: CartItemDto[] = rows.map((r) => ({
      dishId: r.dish.id,
      name: r.dish.name,
      vegType: r.dish.vegType as DishVegType,
      jainFriendly: r.dish.jainFriendly,
      spiceLevel: r.dish.spiceLevel,
      declaredAllergens: [...r.dish.allergens],
      unitPriceInr: r.dish.priceInr,
      quantity: r.quantity,
      lineSubtotalInr: r.dish.priceInr * r.quantity,
      prepMinutes: r.dish.prepMinutes,
      rating: r.dish.rating,
    }));

    const subtotalInr = items.reduce((sum, item) => sum + item.lineSubtotalInr, 0);
    const totalInr = subtotalInr;
    const eta = computeCartEta({
      prepMinutesList: items.map((i) => i.prepMinutes),
      restaurantCoords: { lat: rest.lat, lng: rest.lng },
      userCoords: location.coords,
      locationSource: location.locationSource,
      deliverySpeedKmph,
    });

    const warnings: GuardrailReasonCode[] = [];
    const withinDefaultBudget = totalInr <= profile.defaultBudgetInr;
    if (!withinDefaultBudget) warnings.push("DEFAULT_BUDGET_EXCEEDED");

    const requiresHighValueConfirmation = totalInr > HIGH_VALUE_ORDER_THRESHOLD_INR;
    if (requiresHighValueConfirmation) warnings.push("HIGH_VALUE_CONFIRMATION_REQUIRED");

    let withinExplicitBudget = true;
    if (activeConstraints.maxTotalInr !== undefined) {
      withinExplicitBudget = activeConstraints.strictMaxTotal
        ? totalInr < activeConstraints.maxTotalInr
        : totalInr <= activeConstraints.maxTotalInr;
    }

    return {
      cartId: cartRow.id,
      cartVersion: cartRow.cart_version,
      restaurant: {
        id: rest.id,
        name: rest.name,
        city: rest.city as DatasetCity,
        cuisine: rest.cuisine as DatasetCuisine,
        isOpen: rest.isOpen,
        openHours: rest.openHours,
      },
      items,
      itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
      subtotalInr,
      totalInr,
      eta,
      budget: {
        subtotalInr,
        totalInr,
        defaultBudgetInr: profile.defaultBudgetInr,
        withinDefaultBudget,
        withinExplicitBudget,
        requiresHighValueConfirmation,
        warnings,
      },
      activeConstraints,
      effectiveDiet,
      combinedAllergens,
    };
  }

  function validateDishForCart(params: {
    profile: Awaited<ReturnType<typeof lockCompleteProfile>>;
    target: Awaited<ReturnType<typeof loadDishWithRestaurantLocked>>;
    constraints: ActiveOrderConstraints;
    location: { coords: GeoPoint; locationSource: EtaLocationSource };
    quantity: number;
    projectedTotalInr: number;
  }): void {
    const { profile, target, constraints, location, quantity, projectedTotalInr } = params;
    const eta = computeCartEta({
      prepMinutesList: [target.dish.prepMinutes],
      restaurantCoords: { lat: target.restaurant.lat, lng: target.restaurant.lng },
      userCoords: location.coords,
      locationSource: location.locationSource,
      deliverySpeedKmph,
    });

    const result = evaluateDishEligibility({
      userCity: profile.city,
      profileDiet: profile.diet,
      profileAllergens: profile.allergens,
      defaultBudgetInr: profile.defaultBudgetInr,
      restaurantCity: target.restaurant.city,
      restaurantIsOpen: target.restaurant.isOpen,
      dishName: target.dish.name,
      dishVegType: target.dish.vegType,
      dishJainFriendly: target.dish.jainFriendly,
      dishAllergens: target.dish.allergens,
      dishPriceInr: target.dish.priceInr,
      dishSpiceLevel: target.dish.spiceLevel,
      dishRating: target.dish.rating,
      dishEtaMinutes: eta.etaMinutes,
      requestedDiet: constraints.requestedDiet,
      requestedAllergens: constraints.requestedAllergens,
      constraints: {
        maxPriceInr: constraints.maxPriceInr,
        minSpice: constraints.minSpice,
        maxSpice: constraints.maxSpice,
        maxEtaMinutes: constraints.maxEtaMinutes,
        quantity,
      },
    });

    if (!result.allowed) {
      const primary = result.hardFailures[0] ?? "DIET_CONFLICT";
      const status =
        primary === "RESTAURANT_CLOSED" || primary === "OUTSIDE_DELIVERY_CITY" ? 409 : 400;
      throw new HttpError(
        status,
        primary,
        `Dish ${target.dish.id} cannot be added to cart: ${result.hardFailures.join(", ")}.`,
      );
    }

    if (constraints.maxTotalInr !== undefined) {
      const exceeds = constraints.strictMaxTotal
        ? projectedTotalInr >= constraints.maxTotalInr
        : projectedTotalInr > constraints.maxTotalInr;
      if (exceeds) {
        throw new HttpError(
          409,
          "EXPLICIT_BUDGET_EXCEEDED",
          `Cart total (INR ${projectedTotalInr}) exceeds active explicit budget limit (INR ${constraints.maxTotalInr}). Revise the constraint explicitly to proceed.`,
        );
      }
    }
  }

  async function applyAddOrReplaceInTx(params: {
    tx: Tx;
    userId: string;
    dishId: string;
    quantity: number;
    mode: "add" | "set";
    replaceDishId?: string;
    expectedCartVersion?: number;
    constraintPatch?: AddCartItemInput["constraints"];
  }): Promise<CartDto> {
    const { tx, userId, dishId, quantity, mode, replaceDishId, expectedCartVersion } = params;
    const profile = await lockCompleteProfile(tx, userId);
    const cartRow = await ensureAndLockCart(tx, userId);
    assertExpectedVersion(cartRow.cart_version, expectedCartVersion);

    const nextConstraints = mergeActiveConstraints(
      cartRow.active_constraints,
      params.constraintPatch,
      profile.diet,
    );

    const target = await loadDishWithRestaurantLocked(tx, dishId);
    const existingItems = await tx
      .select({
        dishId: cartItems.dishId,
        quantity: cartItems.quantity,
        unitPriceInr: dishes.priceInr,
      })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cartRow.id));

    if (replaceDishId && !existingItems.some((item) => item.dishId === replaceDishId)) {
      throw new HttpError(
        404,
        "CART_ITEM_NOT_FOUND",
        `Item to replace (${replaceDishId}) is not in the cart.`,
      );
    }

    const remainingAfterReplace = replaceDishId
      ? existingItems.filter((item) => item.dishId !== replaceDishId)
      : existingItems;

    // Single-restaurant policy: NEVER silently clear an existing cart!
    if (
      cartRow.restaurant_id &&
      remainingAfterReplace.length > 0 &&
      cartRow.restaurant_id !== target.restaurant.id
    ) {
      throw new HttpError(
        409,
        "RESTAURANT_CONFLICT",
        `Cart currently contains items from ${cartRow.restaurant_id}. Clear the cart explicitly before adding dishes from ${target.restaurant.id}.`,
      );
    }

    const existingTarget = remainingAfterReplace.find((item) => item.dishId === dishId);
    const nextQty = mode === "add" ? (existingTarget?.quantity ?? 0) + quantity : quantity;

    if (!Number.isInteger(nextQty) || nextQty < 1 || nextQty > MAX_CART_ITEM_QUANTITY) {
      throw new HttpError(
        400,
        "INVALID_QUANTITY",
        `Item quantity must be an integer between 1 and ${MAX_CART_ITEM_QUANTITY}.`,
      );
    }

    const otherSubtotal = remainingAfterReplace
      .filter((item) => item.dishId !== dishId)
      .reduce((sum, item) => sum + item.unitPriceInr * item.quantity, 0);
    const projectedTotalInr = otherSubtotal + target.dish.priceInr * nextQty;

    const location = await resolveLocation(profile);
    // Validate BEFORE any write so invalid replacement never removes the original item.
    validateDishForCart({
      profile,
      target,
      constraints: nextConstraints,
      location,
      quantity: nextQty,
      projectedTotalInr,
    });

    const timestamp = now();

    if (replaceDishId && replaceDishId !== dishId) {
      await tx
        .delete(cartItems)
        .where(and(eq(cartItems.cartId, cartRow.id), eq(cartItems.dishId, replaceDishId)));
    }

    await tx
      .insert(cartItems)
      .values({
        cartId: cartRow.id,
        dishId,
        quantity: nextQty,
        updatedAt: timestamp,
      })
      .onConflictDoUpdate({
        target: [cartItems.cartId, cartItems.dishId],
        set: {
          quantity: nextQty,
          updatedAt: timestamp,
        },
      });

    const nextVersion = cartRow.cart_version + 1;
    await tx
      .update(carts)
      .set({
        restaurantId: target.restaurant.id,
        cartVersion: nextVersion,
        activeConstraints: nextConstraints as Record<string, unknown>,
        updatedAt: timestamp,
      })
      .where(eq(carts.id, cartRow.id));

    await invalidatePendingConfirmations(tx, cartRow.id, timestamp);

    return buildCartDto(tx, profile, {
      id: cartRow.id,
      cart_version: nextVersion,
      restaurant_id: target.restaurant.id,
      active_constraints: nextConstraints,
    });
  }

  return {
    async getCart(userId: string): Promise<CartDto> {
      return db.transaction(async (tx) => {
        const profile = await lockCompleteProfile(tx, userId);
        const existing = await tx
          .select({
            id: carts.id,
            cart_version: carts.cartVersion,
            restaurant_id: carts.restaurantId,
            active_constraints: carts.activeConstraints,
          })
          .from(carts)
          .where(eq(carts.userId, userId))
          .limit(1);
        return buildCartDto(tx, profile, existing[0] ?? null);
      });
    },

    async addOrSetItem(userId: string, input: AddCartItemInput): Promise<CartDto> {
      return db.transaction((tx) =>
        applyAddOrReplaceInTx({
          tx,
          userId,
          dishId: input.dishId,
          quantity: input.quantity,
          mode: input.mode,
          replaceDishId: input.replaceDishId,
          expectedCartVersion: input.expectedCartVersion,
          constraintPatch: input.constraints,
        }),
      );
    },

    async updateItem(userId: string, dishId: string, input: UpdateCartItemInput): Promise<CartDto> {
      return db.transaction(async (tx) => {
        if (input.replaceWithDishId) {
          const targetDishId = input.replaceWithDishId;
          const existingRows = await tx
            .select({ quantity: cartItems.quantity, cartId: cartItems.cartId })
            .from(cartItems)
            .innerJoin(carts, eq(cartItems.cartId, carts.id))
            .where(and(eq(carts.userId, userId), eq(cartItems.dishId, dishId)))
            .limit(1);
          const existingQty = existingRows[0]?.quantity;
          if (!existingQty) {
            throw new HttpError(404, "CART_ITEM_NOT_FOUND", `Dish ${dishId} is not in the cart.`);
          }

          return applyAddOrReplaceInTx({
            tx,
            userId,
            dishId: targetDishId,
            quantity: input.quantity ?? existingQty,
            mode: "set",
            replaceDishId: dishId,
            expectedCartVersion: input.expectedCartVersion,
            constraintPatch: input.constraints,
          });
        }

        return applyAddOrReplaceInTx({
          tx,
          userId,
          dishId,
          quantity: input.quantity!,
          mode: "set",
          expectedCartVersion: input.expectedCartVersion,
          constraintPatch: input.constraints,
        });
      });
    },

    async removeItem(
      userId: string,
      dishId: string,
      expectedCartVersion?: number,
    ): Promise<CartDto> {
      return db.transaction(async (tx) => {
        const profile = await lockCompleteProfile(tx, userId);
        const cartRow = await ensureAndLockCart(tx, userId);
        assertExpectedVersion(cartRow.cart_version, expectedCartVersion);

        const deleted = await tx
          .delete(cartItems)
          .where(and(eq(cartItems.cartId, cartRow.id), eq(cartItems.dishId, dishId)))
          .returning({ id: cartItems.id });

        if (deleted.length === 0) {
          throw new HttpError(404, "CART_ITEM_NOT_FOUND", `Dish ${dishId} is not in the cart.`);
        }

        const remaining = await tx
          .select({ dishId: cartItems.dishId })
          .from(cartItems)
          .where(eq(cartItems.cartId, cartRow.id));

        const nextRestaurantId = remaining.length === 0 ? null : cartRow.restaurant_id;
        const nextVersion = cartRow.cart_version + 1;
        const timestamp = now();

        await tx
          .update(carts)
          .set({
            restaurantId: nextRestaurantId,
            cartVersion: nextVersion,
            updatedAt: timestamp,
          })
          .where(eq(carts.id, cartRow.id));

        await invalidatePendingConfirmations(tx, cartRow.id, timestamp);

        return buildCartDto(tx, profile, {
          id: cartRow.id,
          cart_version: nextVersion,
          restaurant_id: nextRestaurantId,
          active_constraints: cartRow.active_constraints,
        });
      });
    },

    async clearCart(userId: string, expectedCartVersion?: number): Promise<CartDto> {
      return db.transaction(async (tx) => {
        const profile = await lockCompleteProfile(tx, userId);
        const cartRow = await ensureAndLockCart(tx, userId);
        assertExpectedVersion(cartRow.cart_version, expectedCartVersion);

        await tx.delete(cartItems).where(eq(cartItems.cartId, cartRow.id));

        const nextVersion = cartRow.cart_version + 1;
        const timestamp = now();

        await tx
          .update(carts)
          .set({
            restaurantId: null,
            activeConstraints: {},
            cartVersion: nextVersion,
            updatedAt: timestamp,
          })
          .where(eq(carts.id, cartRow.id));

        await invalidatePendingConfirmations(tx, cartRow.id, timestamp);

        return buildCartDto(tx, profile, {
          id: cartRow.id,
          cart_version: nextVersion,
          restaurant_id: null,
          active_constraints: {},
        });
      });
    },
  };
}
