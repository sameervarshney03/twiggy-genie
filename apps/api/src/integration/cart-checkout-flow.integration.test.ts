import crypto from "node:crypto";
import {
  carts,
  createDbClient,
  dishes,
  eq,
  inArray,
  loadRootEnv,
  orderConfirmations,
  orderItems,
  orders,
  user,
  type DbClientHandle,
} from "@twiggy/db";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createBetterAuth } from "../auth/better-auth.js";
import {
  createDrizzleEvalTokenRepository,
  createEvalTokenService,
} from "../auth/eval-token-service.js";
import { createDrizzleProfileRepository, createProfileService } from "../auth/profile-service.js";
import { createCartService } from "../commerce/cart-service.js";
import { createDrizzleCatalogueRepository } from "../commerce/catalogue-repository.js";
import { createCatalogueService } from "../commerce/catalogue-service.js";
import { createCheckoutOrderService } from "../commerce/checkout-order-service.js";
import { parseRuntimeEnv, type RuntimeEnv } from "../config/env.js";
import { assertIsolatedTestDatabaseUrl } from "./test-db-guard.js";

/**
 * Live PostgreSQL integration & concurrency tests for Cart, Two-Round Confirmation,
 * Transactional Checkout, Order Lifecycle, and Cancellation.
 *
 * Strictly guarded by `assertIsolatedTestDatabaseUrl` (isolated Neon testing branch ONLY).
 * Creates & cleans up only synthetic eval users/orders created during this run.
 */
loadRootEnv();

const integrationRequested = process.env.RUN_DB_INTEGRATION_TESTS === "true";
const runSuite = integrationRequested ? describe : describe.skip;

runSuite("live PostgreSQL cart, checkout, concurrency & lifecycle", () => {
  const createdUserIds: string[] = [];
  let env!: RuntimeEnv;
  let dbHandle!: DbClientHandle;
  let app!: Express;
  let mutableClock = new Date();

  async function createEvalUser(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget: number;
  }): Promise<{ token: string; userId: string }> {
    const res = await request(app).post("/api/eval/token").send(profile);
    expect(res.status).toBe(201);
    const token = res.body.token as string;
    const profRes = await request(app).get("/api/profile").set("Authorization", `Bearer ${token}`);
    expect(profRes.status).toBe(200);
    const userId = profRes.body.profile.userId as string;
    createdUserIds.push(userId);
    return { token, userId };
  }

  beforeAll(() => {
    const isolatedTestDbUrl = assertIsolatedTestDatabaseUrl({
      TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
      DATABASE_URL: process.env.DATABASE_URL,
      DIRECT_URL: process.env.DIRECT_URL,
    });

    env = parseRuntimeEnv({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: isolatedTestDbUrl,
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? crypto.randomBytes(32).toString("hex"),
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "http://localhost:4000",
      WEB_ORIGIN: process.env.WEB_ORIGIN ?? "http://localhost:3000",
      DELIVERY_SPEED_KMPH: "20",
      CONFIRMATION_TTL_SECONDS: "300",
    });

    dbHandle = createDbClient(env.DATABASE_URL, { max: 8 });
    const auth = createBetterAuth({ db: dbHandle.db, env });
    const evalTokenService = createEvalTokenService({
      repo: createDrizzleEvalTokenRepository(dbHandle.db),
      ttlSeconds: env.EVAL_TOKEN_TTL_SECONDS,
    });
    const profileService = createProfileService({
      repo: createDrizzleProfileRepository(dbHandle.db),
    });
    const catalogueRepo = createDrizzleCatalogueRepository(dbHandle.db);
    const catalogueService = createCatalogueService({
      catalogueRepo,
      profileService,
      deliverySpeedKmph: env.DELIVERY_SPEED_KMPH,
    });
    const cartService = createCartService({
      db: dbHandle.db,
      catalogueRepo,
      deliverySpeedKmph: env.DELIVERY_SPEED_KMPH,
      now: () => mutableClock,
    });
    const checkoutOrderService = createCheckoutOrderService({
      db: dbHandle.db,
      catalogueRepo,
      deliverySpeedKmph: env.DELIVERY_SPEED_KMPH,
      confirmationTtlSeconds: env.CONFIRMATION_TTL_SECONDS,
      now: () => mutableClock,
    });

    app = createApp({
      env,
      authHandler: toNodeHandler(auth),
      getSession: async (req) => {
        const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
        return session ? { userId: session.user.id } : null;
      },
      evalTokenService,
      profileService,
      catalogueService,
      cartService,
      checkoutOrderService,
    });
  });

  afterAll(async () => {
    if (!dbHandle) return;
    try {
      if (createdUserIds.length > 0) {
        // Delete orders first (orders.user_id uses ON DELETE RESTRICT)
        await dbHandle.db.delete(orders).where(inArray(orders.userId, createdUserIds));
        await dbHandle.db.delete(user).where(inArray(user.id, createdUserIds));
      }
    } finally {
      await dbHandle.close();
    }
  });

  it("executes full end-to-end smoke flow: search -> add -> update -> preview -> place -> track -> cancel", async () => {
    mutableClock = new Date();
    const { token, userId } = await createEvalUser({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 1000,
    });

    // Empty cart
    const empty = await request(app).get("/api/cart").set("Authorization", `Bearer ${token}`);
    expect(empty.status).toBe(200);
    expect(empty.body.items).toEqual([]);

    // Search eligible food
    const search = await request(app)
      .get("/api/dishes/search")
      .set("Authorization", `Bearer ${token}`)
      .query({ minSpice: "3", maxTotal: "300", strictMaxTotal: "true", maxEtaMinutes: "30" });
    expect(search.status).toBe(200);
    const chosenDish = search.body.results[0];
    expect(chosenDish).toBeDefined();

    // Add valid dish
    const added = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${token}`)
      .send({ dishId: chosenDish.id, quantity: 1, mode: "add" });
    expect(added.status).toBe(200);
    expect(added.body.items[0].dishId).toBe(chosenDish.id);
    expect(added.body.cartVersion).toBe(2);

    // Update quantity
    const updated = await request(app)
      .patch(`/api/cart/items/${chosenDish.id as string}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ quantity: 2, expectedCartVersion: 2 });
    expect(updated.status).toBe(200);
    expect(updated.body.items[0].quantity).toBe(2);
    expect(updated.body.totalInr).toBe(chosenDish.priceInr * 2);
    expect(updated.body.cartVersion).toBe(3);

    // Stale expectedCartVersion rejected
    const stale = await request(app)
      .patch(`/api/cart/items/${chosenDish.id as string}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ quantity: 3, expectedCartVersion: 2 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("CART_VERSION_CONFLICT");

    // Preview order
    const preview = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(preview.status).toBe(200);
    expect(preview.body.confirmation_id).toBeDefined();
    expect(preview.body.totalInr).toBe(chosenDish.priceInr * 2);

    // Place order
    const placed = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(placed.status).toBe(201);
    const orderId = placed.body.id as string;
    expect(placed.body.status).toBe("PLACED");
    expect(placed.body.canCancel).toBe(true);

    // Cart cleared after checkout
    const afterCart = await request(app).get("/api/cart").set("Authorization", `Bearer ${token}`);
    expect(afterCart.body.items).toEqual([]);

    // Exactly one order & immutable snapshots exist in DB
    const dbOrders = await dbHandle.db.select().from(orders).where(eq(orders.userId, userId));
    expect(dbOrders.length).toBe(1);
    const dbItems = await dbHandle.db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));
    expect(dbItems.length).toBe(1);
    expect(dbItems[0]?.unitPriceInrSnapshot).toBe(chosenDish.priceInr);

    // Reused confirmation rejected
    const replay = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe("CONFIRMATION_ALREADY_CONSUMED");

    // Track in PLACED -> advance clock to ACCEPTED (16s) -> cancel allowed!
    const t0 = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set("Authorization", `Bearer ${token}`);
    expect(t0.status).toBe(200);
    expect(t0.body.status).toBe("PLACED");

    mutableClock = new Date(mutableClock.getTime() + 16_000);
    const t1 = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set("Authorization", `Bearer ${token}`);
    expect(t1.body.status).toBe("ACCEPTED");
    expect(t1.body.canCancel).toBe(true);

    const cancelled = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set("Authorization", `Bearer ${token}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("CANCELLED");

    // Idempotent repeat cancellation
    const repeatCancel = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set("Authorization", `Bearer ${token}`);
    expect(repeatCancel.status).toBe(200);
    expect(repeatCancel.body.cancelledAt).toBe(cancelled.body.cancelledAt);

    // Cancelled order never advances even after 500 seconds
    mutableClock = new Date(mutableClock.getTime() + 500_000);
    const afterCancelled = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set("Authorization", `Bearer ${token}`);
    expect(afterCancelled.body.status).toBe("CANCELLED");

    console.log(
      "PHASE_2C_SMOKE_RESULT:",
      JSON.stringify({
        dishId: chosenDish.id,
        quantity: 2,
        totalInr: placed.body.totalAmountInr,
        orderId,
        finalStatus: afterCancelled.body.status,
      }),
    );
  });

  it("enforces high-value (>INR 2000) two-round confirmation without bypass boolean", async () => {
    mutableClock = new Date();
    const { token, userId } = await createEvalUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });

    // Pick D0001 (Mysore Masala Dosa, R001, INR 343) x 6 = INR 2,058 (>2000 and >defaultBudget 1000)
    await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${token}`)
      .send({ dishId: "D0001", quantity: 6, mode: "set" });

    const preview = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(preview.status).toBe(200);
    expect(preview.body.totalInr).toBe(343 * 6);
    expect(preview.body.requiresHighValueConfirmation).toBe(true);
    expect(preview.body.requiresDefaultBudgetConfirmation).toBe(true);
    expect(preview.body.requiredNextAction).toBe("HIGH_VALUE_AND_BUDGET_RECONFIRMATION_REQUIRED");

    // Round-1 placement MUST return 409 challenge and create NO order
    const round1 = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(round1.status).toBe(409);
    expect(round1.body.error.code).toBe("ADDITIONAL_CONFIRMATION_REQUIRED");
    expect(round1.body.challenge.round).toBe(2);
    const round2Id = round1.body.challenge.confirmation_id as string;

    const midOrders = await dbHandle.db.select().from(orders).where(eq(orders.userId, userId));
    expect(midOrders.length).toBe(0);

    // Original round-1 confirmation is now invalidated
    const retryRound1 = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(retryRound1.status).toBe(409);
    expect(retryRound1.body.error.code).toBe("CONFIRMATION_INVALIDATED");

    // Round-2 confirmation completes checkout cleanly (exactly 1 order)
    const round2 = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: round2Id });
    expect(round2.status).toBe(201);
    expect(round2.body.totalAmountInr).toBe(2058);

    // Reject cancellation once clock advances to PREPARING (35s)
    mutableClock = new Date(mutableClock.getTime() + 35_000);
    const lateCancel = await request(app)
      .post(`/api/orders/${round2.body.id as string}/cancel`)
      .set("Authorization", `Bearer ${token}`);
    expect(lateCancel.status).toBe(409);
    expect(lateCancel.body.error.code).toBe("CANCELLATION_NOT_ALLOWED");

    console.log(
      "PHASE_2C_HIGH_VALUE_RESULT:",
      JSON.stringify({
        dishId: "D0001",
        quantity: 6,
        totalInr: 2058,
        round1Status: round1.status,
        round2Status: round2.status,
        lateCancelStatus: lateCancel.status,
      }),
    );
  });

  it("enforces guardrails, atomic replacement, explicit caps, cart invalidation, and cross-user isolation", async () => {
    mutableClock = new Date();
    const uA = await createEvalUser({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 1000,
    });
    const uB = await createEvalUser({
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });

    // Reject closed restaurant R013 dish
    const closedDishRows = await dbHandle.db
      .select({ id: dishes.id })
      .from(dishes)
      .where(eq(dishes.restaurantId, "R013"))
      .limit(1);
    const closedAdd = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({ dishId: closedDishRows[0]!.id, quantity: 1 });
    expect(closedAdd.status).toBe(409);
    expect(closedAdd.body.error.code).toBe("RESTAURANT_CLOSED");

    // Reject direct peanut dish for peanut-allergic user
    const peanutRows = await dbHandle.db
      .select({ id: dishes.id })
      .from(dishes)
      .where(eq(dishes.restaurantId, "R007"));
    const chikki = await dbHandle.db
      .select({ id: dishes.id, name: dishes.name })
      .from(dishes)
      .where(eq(dishes.restaurantId, "R007"));
    const peanutDish = chikki.find((d) => /peanut/i.test(d.name)) ?? peanutRows[0]!;
    const peanutAdd = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({ dishId: peanutDish.id, quantity: 1 });
    expect(peanutAdd.status).toBe(400);
    expect(peanutAdd.body.error.code).toBe("ALLERGEN_CONFLICT");

    // Add valid dish D0001 (R001, INR 343) with explicit hard cap maxTotalInr=400
    const addOk = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({
        dishId: "D0001",
        quantity: 1,
        constraints: { maxTotalInr: 400, requestedAllergens: ["soy"] },
      });
    expect(addOk.status).toBe(200);

    // Cross-restaurant conflict (R085 dish) without clearing R001 cart
    const crossRest = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({ dishId: "D2114", quantity: 1 });
    expect(crossRest.status).toBe(409);
    expect(crossRest.body.error.code).toBe("RESTAURANT_CONFLICT");

    // Failed atomic replacement preserves D0001
    const badReplace = await request(app)
      .patch("/api/cart/items/D0001")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({ replaceWithDishId: peanutDish.id });
    expect(badReplace.status).toBeGreaterThanOrEqual(400);
    const stillThere = await request(app)
      .get("/api/cart")
      .set("Authorization", `Bearer ${uA.token}`);
    expect(stillThere.body.items[0].dishId).toBe("D0001");

    // Preview invalidated by subsequent cart mutation
    const p1 = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({});
    expect(p1.status).toBe(200);

    // Explicit hard cap blocks quantity=2 (686 > 400)
    const overCap = await request(app)
      .patch("/api/cart/items/D0001")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({ quantity: 2 });
    expect(overCap.status).toBe(409);
    expect(overCap.body.error.code).toBe("EXPLICIT_BUDGET_EXCEEDED");

    // New preview supersedes p1
    const p2 = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({});
    expect(p2.status).toBe(200);
    const oldUse = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({ confirmation_id: p1.body.confirmation_id });
    expect(oldUse.status).toBe(409);
    expect(oldUse.body.error.code).toBe("CONFIRMATION_INVALIDATED");

    // Cross-user confirmation theft rejected (404)
    const theft = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${uB.token}`)
      .send({ confirmation_id: p2.body.confirmation_id });
    expect(theft.status).toBe(404);

    // Cross-user order access rejected after uA places order
    const placedA = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${uA.token}`)
      .send({ confirmation_id: p2.body.confirmation_id });
    expect(placedA.status).toBe(201);

    const otherView = await request(app)
      .get(`/api/orders/${placedA.body.id as string}`)
      .set("Authorization", `Bearer ${uB.token}`);
    expect(otherView.status).toBe(404);
    const otherCancel = await request(app)
      .post(`/api/orders/${placedA.body.id as string}/cancel`)
      .set("Authorization", `Bearer ${uB.token}`);
    expect(otherCancel.status).toBe(404);
  });

  it("handles real concurrent requests safely (double checkout, concurrent cart creation, concurrent cancel)", async () => {
    mutableClock = new Date();
    const { token, userId } = await createEvalUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });

    // 1. Concurrent cart creation produces strictly 1 cart row
    const addResults = await Promise.all([
      request(app)
        .post("/api/cart/items")
        .set("Authorization", `Bearer ${token}`)
        .send({ dishId: "D0001", quantity: 1, mode: "add" }),
      request(app)
        .post("/api/cart/items")
        .set("Authorization", `Bearer ${token}`)
        .send({ dishId: "D0001", quantity: 1, mode: "add" }),
    ]);
    expect(addResults.every((r) => r.status === 200)).toBe(true);
    const userCarts = await dbHandle.db.select().from(carts).where(eq(carts.userId, userId));
    expect(userCarts.length).toBe(1);

    // Reset to qty 1 so checkout total <= default budget (single round)
    await request(app)
      .patch("/api/cart/items/D0001")
      .set("Authorization", `Bearer ${token}`)
      .send({ quantity: 1 });

    // 2. Two simultaneous place_order calls with ONE confirmation create EXACTLY ONE order
    const preview = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(preview.status).toBe(200);
    const confId = preview.body.confirmation_id as string;

    const [c1, c2] = await Promise.all([
      request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${token}`)
        .send({ confirmation_id: confId }),
      request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${token}`)
        .send({ confirmation_id: confId }),
    ]);

    const statuses = [c1.status, c2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const dbOrders = await dbHandle.db.select().from(orders).where(eq(orders.userId, userId));
    expect(dbOrders.length).toBe(1);

    const confRows = await dbHandle.db
      .select({ status: orderConfirmations.status })
      .from(orderConfirmations)
      .where(eq(orderConfirmations.id, confId));
    expect(confRows[0]?.status).toBe("CONSUMED");

    // 3. Concurrent cancellation calls remain idempotent and consistent
    const orderId = dbOrders[0]!.id;
    const [x1, x2] = await Promise.all([
      request(app).post(`/api/orders/${orderId}/cancel`).set("Authorization", `Bearer ${token}`),
      request(app).post(`/api/orders/${orderId}/cancel`).set("Authorization", `Bearer ${token}`),
    ]);
    expect(x1.status).toBe(200);
    expect(x2.status).toBe(200);
    expect(x1.body.status).toBe("CANCELLED");
    expect(x2.body.status).toBe("CANCELLED");

    console.log(
      "PHASE_2C_CONCURRENCY_RESULT:",
      JSON.stringify({
        cartRowsAfterConcurrentAdds: userCarts.length,
        concurrentCheckoutStatuses: statuses,
        ordersCreated: dbOrders.length,
        concurrentCancelStatuses: [x1.status, x2.status],
      }),
    );
  });
});
