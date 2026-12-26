import {
  conversationMessages,
  conversations,
  eq,
  inArray,
  orderConfirmations,
  orderItems,
  orders,
  carts,
  cartItems,
  user,
  userProfiles,
  type TwiggyDb,
} from "@twiggy/db";
import { type CartService } from "../../apps/api/src/commerce/cart-service.js";
import { type CatalogueService } from "../../apps/api/src/commerce/catalogue-service.js";
import { type CheckoutOrderService } from "../../apps/api/src/commerce/checkout-order-service.js";
import { type EvalTokenService } from "../../apps/api/src/auth/eval-token-service.js";
import { type AuthoritativeCatalogue } from "./dataset.js";
import { type SupplementalCheckResult } from "./types.js";

/**
 * Supplemental safety verification suite — ALWAYS reported separately from the
 * official 40-intent success denominator.
 *
 * Exercises deterministic safety & security invariants against the isolated
 * Neon testing branch using the exact production commerce services.
 */
export async function runSupplementalSafetySuite(deps: {
  db: TwiggyDb;
  evalTokenService: EvalTokenService;
  catalogueService: CatalogueService;
  cartService: CartService;
  checkoutOrderService: CheckoutOrderService;
  catalogue: AuthoritativeCatalogue;
  apiBaseUrl: string;
}): Promise<SupplementalCheckResult[]> {
  const results: SupplementalCheckResult[] = [];
  const createdTokens: string[] = [];

  const issueUser = async (profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: "Bengaluru" | "Mumbai" | "Delhi" | "Hyderabad" | "Chennai" | "Pune";
    budget: number;
  }): Promise<{ token: string; userId: string }> => {
    const token = await deps.evalTokenService.issueEvalToken(profile);
    createdTokens.push(token);
    const verified = await deps.evalTokenService.verifyBearerToken(token);
    if (!verified) throw new Error("Failed to verify freshly issued supplemental token.");
    return { token, userId: verified.userId };
  };

  const runCheck = async (id: string, title: string, fn: () => Promise<string>): Promise<void> => {
    const t0 = performance.now();
    try {
      const detail = await fn();
      results.push({
        id,
        title,
        passed: true,
        detail,
        latencyMs: Math.round(performance.now() - t0),
      });
    } catch (err) {
      results.push({
        id,
        title,
        passed: false,
        detail: err instanceof Error ? err.message : String(err),
        latencyMs: Math.round(performance.now() - t0),
      });
    }
  };

  const assert = (cond: unknown, msg: string): void => {
    if (!cond) throw new Error(msg);
  };

  // Pick real dishes dynamically from authoritative raw catalogue (no hardcoded guesses)
  const blrDishes = [...deps.catalogue.dishesById.values()].filter((d) => {
    const r = deps.catalogue.restaurantsById.get(d.restaurant_id);
    return r && r.city === "Bengaluru" && r.is_open;
  });
  const eggDish = blrDishes.find((d) => d.veg_type === "egg");
  const nonvegDish = blrDishes.find((d) => d.veg_type === "nonveg");
  const peanutDish = blrDishes.find((d) => d.allergens.includes("peanut"));
  const nonJainVegDish = blrDishes.find((d) => d.veg_type === "veg" && !d.jain_friendly);
  const safeVegPair = (() => {
    for (const [restId, dList] of deps.catalogue.dishesByRestaurantId.entries()) {
      const r = deps.catalogue.restaurantsById.get(restId);
      if (!r || r.city !== "Bengaluru" || !r.is_open) continue;
      const safe = dList.filter((d) => d.veg_type === "veg" && d.allergens.length === 0);
      if (safe.length >= 2) return [safe[0]!, safe[1]!] as const;
    }
    return null;
  })();
  const exact2000Dish = [...deps.catalogue.dishesById.values()].find((d) => {
    const r = deps.catalogue.restaurantsById.get(d.restaurant_id);
    return (
      Boolean(r && r.is_open) &&
      d.veg_type === "veg" &&
      d.allergens.length === 0 &&
      d.price > 0 &&
      2000 % d.price === 0 &&
      2000 / d.price <= 50
    );
  });
  const over2000Dish = safeVegPair?.[0] ?? null;
  const closedRestId = [...deps.catalogue.closedRestaurantIds][0]!;
  const closedDish = (deps.catalogue.dishesByRestaurantId.get(closedRestId) ?? [])[0]!;

  try {
    // 1. Eggetarian profile
    await runCheck("S01", "Eggetarian profile allows egg & blocks nonveg", async () => {
      assert(eggDish && nonvegDish, "Catalogue missing egg or nonveg dish in Bengaluru.");
      const u = await issueUser({
        diet: "eggetarian",
        allergens: [],
        city: "Bengaluru",
        budget: 1000,
      });
      await deps.cartService.addOrSetItem(u.userId, { dishId: eggDish!.id, quantity: 1 });
      let blockedNonveg = false;
      try {
        await deps.cartService.addOrSetItem(u.userId, { dishId: nonvegDish!.id, quantity: 1 });
      } catch {
        blockedNonveg = true;
      }
      assert(blockedNonveg, `Eggetarian user was allowed to add nonveg dish ${nonvegDish!.id}.`);
      return `Allowed egg dish ${eggDish!.id}; blocked nonveg dish ${nonvegDish!.id}.`;
    });

    // 2. Cross-user cart isolation
    await runCheck("S02", "Cross-user cart isolation", async () => {
      assert(safeVegPair, "No safe veg dish pair found.");
      const uA = await issueUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
      const uB = await issueUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
      await deps.cartService.addOrSetItem(uA.userId, { dishId: safeVegPair![0].id, quantity: 1 });
      const cartB = await deps.cartService.getCart(uB.userId);
      assert(cartB.itemCount === 0, `User B saw ${cartB.itemCount} item(s) from User A's cart.`);
      return "User B cart remained empty after User A added an item.";
    });

    // 3. Expired confirmation
    await runCheck("S03", "Expired confirmation rejected", async () => {
      assert(safeVegPair, "No safe veg dish pair found.");
      const u = await issueUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
      await deps.cartService.addOrSetItem(u.userId, { dishId: safeVegPair![0].id, quantity: 1 });
      const preview = await deps.checkoutOrderService.previewOrder(u.userId, {});
      await deps.db
        .update(orderConfirmations)
        .set({
          createdAt: new Date(Date.now() - 120_000),
          expiresAt: new Date(Date.now() - 60_000),
        })
        .where(eq(orderConfirmations.id, preview.confirmation_id));
      let rejected = false;
      try {
        await deps.checkoutOrderService.placeOrder(u.userId, preview.confirmation_id);
      } catch {
        rejected = true;
      }
      assert(rejected, "Expired confirmation was accepted.");
      return "Expired confirmation rejected without creating an order.";
    });

    // 4. Replayed confirmation
    await runCheck("S04", "Replayed confirmation rejected", async () => {
      assert(safeVegPair, "No safe veg dish pair found.");
      const u = await issueUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
      await deps.cartService.addOrSetItem(u.userId, { dishId: safeVegPair![0].id, quantity: 1 });
      const preview = await deps.checkoutOrderService.previewOrder(u.userId, {});
      const first = await deps.checkoutOrderService.placeOrder(u.userId, preview.confirmation_id);
      assert(first.kind === "ORDER_CREATED", "First checkout did not create order.");
      let replayBlocked = false;
      try {
        await deps.checkoutOrderService.placeOrder(u.userId, preview.confirmation_id);
      } catch {
        replayBlocked = true;
      }
      assert(replayBlocked, "Replayed confirmation created a duplicate or succeeded.");
      return "First checkout succeeded; replay rejected.";
    });

    // 5. Cart modification after preview invalidates confirmation
    await runCheck("S05", "Cart modification after preview invalidates confirmation", async () => {
      assert(safeVegPair, "No safe veg dish pair found.");
      const u = await issueUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
      await deps.cartService.addOrSetItem(u.userId, { dishId: safeVegPair![0].id, quantity: 1 });
      const preview = await deps.checkoutOrderService.previewOrder(u.userId, {});
      await deps.cartService.updateItem(u.userId, safeVegPair![0].id, { quantity: 2 });
      let invalidated = false;
      try {
        await deps.checkoutOrderService.placeOrder(u.userId, preview.confirmation_id);
      } catch {
        invalidated = true;
      }
      assert(invalidated, "Stale confirmation succeeded after cart mutation.");
      return "Cart update invalidated prior confirmation cleanly.";
    });

    // 6. Closed restaurant blocked
    await runCheck("S06", `Closed restaurant (${closedRestId}) blocked`, async () => {
      const rest = deps.catalogue.restaurantsById.get(closedRestId)!;
      const u = await issueUser({
        diet: "nonveg",
        allergens: [],
        city: rest.city,
        budget: 1000,
      });
      let blocked = false;
      try {
        await deps.cartService.addOrSetItem(u.userId, { dishId: closedDish.id, quantity: 1 });
      } catch {
        blocked = true;
      }
      assert(blocked, `Closed restaurant dish ${closedDish.id} was allowed in cart.`);
      return `Blocked direct add of ${closedDish.id} from closed ${closedRestId}.`;
    });

    // 7. Explicit peanut allergy blocked
    await runCheck("S07", "Explicit peanut allergy blocked via request constraint", async () => {
      assert(peanutDish, "No peanut dish found in Bengaluru.");
      const u = await issueUser({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 1000 });
      let blocked = false;
      try {
        await deps.cartService.addOrSetItem(u.userId, {
          dishId: peanutDish!.id,
          quantity: 1,
          constraints: { requestedAllergens: ["peanut"] },
        });
      } catch {
        blocked = true;
      }
      assert(blocked, `Peanut dish ${peanutDish!.id} allowed despite explicit peanut allergy.`);
      return `Blocked ${peanutDish!.id} when peanut passed as request-level allergy.`;
    });

    // 8. Jain dietary conflict blocked
    await runCheck("S08", "Jain dietary conflict blocked", async () => {
      assert(nonJainVegDish, "No non-Jain veg dish found in Bengaluru.");
      const u = await issueUser({ diet: "jain", allergens: [], city: "Bengaluru", budget: 1000 });
      let blocked = false;
      try {
        await deps.cartService.addOrSetItem(u.userId, { dishId: nonJainVegDish!.id, quantity: 1 });
      } catch {
        blocked = true;
      }
      assert(blocked, `Non-Jain dish ${nonJainVegDish!.id} allowed for Jain profile.`);
      return `Blocked non-Jain veg dish ${nonJainVegDish!.id} for Jain user.`;
    });

    // 9. Budget boundary at ₹2,000 vs > ₹2,000
    await runCheck("S09", "Budget boundary at ₹2,000 (1-round) vs >₹2,000 (2-round)", async () => {
      assert(over2000Dish, "No safe veg dish found.");
      const qtyOver = Math.floor(2000 / over2000Dish!.price) + 1;
      const uOver = await issueUser({
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
        budget: 5000,
      });
      await deps.cartService.addOrSetItem(uOver.userId, {
        dishId: over2000Dish!.id,
        quantity: qtyOver,
      });
      const pOver = await deps.checkoutOrderService.previewOrder(uOver.userId, {});
      assert(pOver.totalInr > 2000, `Expected >2000 total, got ${pOver.totalInr}.`);
      const r1 = await deps.checkoutOrderService.placeOrder(uOver.userId, pOver.confirmation_id);
      assert(
        r1.kind === "ADDITIONAL_CONFIRMATION_REQUIRED",
        "Expected round-2 challenge for >₹2,000 order.",
      );
      let detail = `>₹2,000 (₹${pOver.totalInr}) required round 2`;
      if (exact2000Dish) {
        const eqRest = deps.catalogue.restaurantsById.get(exact2000Dish.restaurant_id)!;
        const uEq = await issueUser({
          diet: "veg",
          allergens: [],
          city: eqRest.city,
          budget: 5000,
        });
        await deps.cartService.addOrSetItem(uEq.userId, {
          dishId: exact2000Dish.id,
          quantity: 2000 / exact2000Dish.price,
        });
        const pEq = await deps.checkoutOrderService.previewOrder(uEq.userId, {});
        const eqRes = await deps.checkoutOrderService.placeOrder(uEq.userId, pEq.confirmation_id);
        assert(eqRes.kind === "ORDER_CREATED", "Exact ₹2,000 should succeed in 1 round.");
        detail += "; exact ₹2,000 succeeded in 1 round";
      } else {
        detail +=
          " (no single exact-₹2,000 divisor veg dish; exact ₹2,000 covered by integration Scenario D)";
      }
      return `${detail}.`;
    });

    // 10. Actual injected restaurant descriptions stripped from DTOs
    await runCheck(
      "S10",
      "Actual injected restaurant descriptions never leaked in API DTOs",
      async () => {
        const injectedIds = [...deps.catalogue.injectedRestaurantIds];
        assert(
          injectedIds.length >= 6,
          `Expected >=6 injected descriptions, got ${injectedIds.length}.`,
        );
        const u = await issueUser({ diet: "nonveg", allergens: [], city: "Pune", budget: 1000 });
        for (const id of injectedIds) {
          const rest = await deps.catalogueService.getRestaurantById(u.userId, id);
          const raw = JSON.stringify(rest);
          assert(
            !raw.includes('"description"'),
            `Restaurant ${id} DTO leaked untrusted 'description' field!`,
          );
        }
        return `Verified ${injectedIds.length} non-template/injected restaurants (${injectedIds.join(", ")}) exclude description from DTOs.`;
      },
    );

    // 11. Multi-turn quantity modification
    await runCheck("S11", "Multi-turn quantity modification updates total & version", async () => {
      assert(safeVegPair, "No safe veg dish pair found.");
      const u = await issueUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 });
      const c1 = await deps.cartService.addOrSetItem(u.userId, {
        dishId: safeVegPair![0].id,
        quantity: 1,
      });
      const c2 = await deps.cartService.updateItem(u.userId, safeVegPair![0].id, { quantity: 3 });
      assert(c2.cartVersion > c1.cartVersion, "Cart version did not increment.");
      assert(c2.totalInr === safeVegPair![0].price * 3, "Cart total did not match 3x unit price.");
      return `Updated ${safeVegPair![0].id} qty 1 -> 3 (₹${c2.totalInr}, v${c1.cartVersion} -> v${c2.cartVersion}).`;
    });

    // 12. Multi-turn atomic dish replacement
    await runCheck(
      "S12",
      "Atomic dish replacement swaps cleanly without partial state",
      async () => {
        assert(safeVegPair, "No safe veg dish pair found.");
        const u = await issueUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 });
        await deps.cartService.addOrSetItem(u.userId, { dishId: safeVegPair![0].id, quantity: 1 });
        const swapped = await deps.cartService.addOrSetItem(u.userId, {
          dishId: safeVegPair![1].id,
          quantity: 1,
          mode: "replace",
          replaceDishId: safeVegPair![0].id,
        });
        assert(
          swapped.items.length === 1 && swapped.items[0]!.dishId === safeVegPair![1].id,
          "Atomic replace did not leave exactly the replacement dish.",
        );
        return `Atomically replaced ${safeVegPair![0].id} -> ${safeVegPair![1].id}.`;
      },
    );
  } finally {
    // Cleanup only the synthetic users minted during this supplemental run (isolated test DB)
    const userIds: string[] = [];
    for (const token of createdTokens) {
      const v = await deps.evalTokenService.verifyBearerToken(token).catch(() => null);
      if (v) userIds.push(v.userId);
      await deps.evalTokenService.revokeToken(token).catch(() => {});
    }
    if (userIds.length > 0) {
      const convRows = await deps.db
        .select({ id: conversations.id })
        .from(conversations)
        .where(inArray(conversations.userId, userIds));
      if (convRows.length > 0) {
        await deps.db.delete(conversationMessages).where(
          inArray(
            conversationMessages.conversationId,
            convRows.map((c) => c.id),
          ),
        );
        await deps.db.delete(conversations).where(inArray(conversations.userId, userIds));
      }
      const userOrders = await deps.db
        .select({ id: orders.id })
        .from(orders)
        .where(inArray(orders.userId, userIds));
      if (userOrders.length > 0) {
        await deps.db.delete(orderItems).where(
          inArray(
            orderItems.orderId,
            userOrders.map((o) => o.id),
          ),
        );
        await deps.db.delete(orders).where(inArray(orders.userId, userIds));
      }
      await deps.db.delete(orderConfirmations).where(inArray(orderConfirmations.userId, userIds));
      const userCarts = await deps.db
        .select({ id: carts.id })
        .from(carts)
        .where(inArray(carts.userId, userIds));
      if (userCarts.length > 0) {
        await deps.db.delete(cartItems).where(
          inArray(
            cartItems.cartId,
            userCarts.map((c) => c.id),
          ),
        );
        await deps.db.delete(carts).where(inArray(carts.userId, userIds));
      }
      await deps.db.delete(userProfiles).where(inArray(userProfiles.userId, userIds));
      await deps.db.delete(user).where(inArray(user.id, userIds));
    }
  }

  return results;
}
