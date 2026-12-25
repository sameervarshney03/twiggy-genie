import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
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
  restaurants,
  user,
  type DbClientHandle,
} from "@twiggy/db";
import { MCP_TOOL_NAMES } from "@twiggy/shared";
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
 * Live end-to-end MCP integration tests using the real @modelcontextprotocol/sdk
 * Client + StreamableHTTPClientTransport over HTTP against the isolated Neon
 * testing branch (strictly guarded by `assertIsolatedTestDatabaseUrl`).
 */
loadRootEnv();

const integrationRequested = process.env.RUN_DB_INTEGRATION_TESTS === "true";
const runSuite = integrationRequested ? describe : describe.skip;

function parseToolError(result: { isError?: boolean; content: unknown[] }): {
  code: string;
  message: string;
} {
  expect(result.isError).toBe(true);
  const first = result.content[0] as { type: "text"; text: string };
  try {
    const parsed = JSON.parse(first.text) as { error?: { code?: string; message?: string } };
    if (parsed.error?.code) {
      return { code: parsed.error.code, message: parsed.error.message ?? "" };
    }
  } catch {
    // SDK validation / protocol error text
  }
  return { code: "PROTOCOL_OR_VALIDATION_ERROR", message: first.text };
}

runSuite("live MCP Streamable HTTP integration (Scenarios A-G)", () => {
  const createdUserIds: string[] = [];
  let env!: RuntimeEnv;
  let dbHandle!: DbClientHandle;
  let app!: Express;
  let httpServer!: http.Server;
  let mcpUrl!: string;
  let mutableClock = new Date();
  let evalTokenService!: ReturnType<typeof createEvalTokenService>;

  async function createEvalClient(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget: number;
  }): Promise<{ client: Client; token: string; userId: string }> {
    const tokenRes = await request(app).post("/api/eval/token").send(profile);
    expect(tokenRes.status).toBe(201);
    expect(Object.keys(tokenRes.body)).toEqual(["token"]);
    const token = tokenRes.body.token as string;

    const profRes = await request(app).get("/api/profile").set("Authorization", `Bearer ${token}`);
    expect(profRes.status).toBe(200);
    const userId = profRes.body.profile.userId as string;
    createdUserIds.push(userId);

    const client = new Client({ name: "twiggy-mcp-it", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    return { client, token, userId };
  }

  async function callTool<T = Record<string, unknown>>(
    client: Client,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError?: boolean; structured?: T; raw: Awaited<ReturnType<Client["callTool"]>> }> {
    const raw = await client.callTool({ name, arguments: args });
    return {
      isError: raw.isError === true,
      structured: raw.structuredContent as T | undefined,
      raw,
    };
  }

  beforeAll(async () => {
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
    evalTokenService = createEvalTokenService({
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

    httpServer = http.createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
    const { port } = httpServer.address() as AddressInfo;
    mcpUrl = `http://127.0.0.1:${port}/mcp`;
  });

  afterAll(async () => {
    try {
      if (createdUserIds.length > 0) {
        const userOrders = await dbHandle.db
          .select({ id: orders.id })
          .from(orders)
          .where(inArray(orders.userId, createdUserIds));
        const orderIds = userOrders.map((o) => o.id);
        if (orderIds.length > 0) {
          await dbHandle.db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
          await dbHandle.db.delete(orders).where(inArray(orders.id, orderIds));
        }
        await dbHandle.db
          .delete(orderConfirmations)
          .where(inArray(orderConfirmations.userId, createdUserIds));
        await dbHandle.db.delete(carts).where(inArray(carts.userId, createdUserIds));
        await dbHandle.db.delete(user).where(inArray(user.id, createdUserIds));
      }
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await dbHandle.close();
    }
  });

  it("Scenario A: standard ordering flow (tools/list, search, menu, add/set/remove/clear, preview, place, track, cancel)", async () => {
    mutableClock = new Date();
    const { client, userId } = await createEvalClient({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });

    try {
      const listed = await client.listTools();
      expect(listed.tools.map((t) => t.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());

      const search = await callTool<{
        results: Array<{ id: string; sampleMatchingDishes: Array<{ id: string }> }>;
      }>(client, "search_restaurants", { maxPrice: 400 });
      expect(search.isError).toBe(false);
      expect(search.structured!.results.length).toBeGreaterThan(0);

      const restId = search.structured!.results[0]!.id;
      const menu = await callTool<{
        restaurant: { id: string; isOpen: boolean };
        items: Array<{ id: string; priceInr: number }>;
      }>(client, "get_menu", { restaurant_id: restId, maxPrice: 400 });
      expect(menu.isError).toBe(false);
      expect(menu.structured!.restaurant.isOpen).toBe(true);
      expect(menu.structured!.items.length).toBeGreaterThan(0);

      const dish1 = menu.structured!.items[0]!;
      const dish2 = menu.structured!.items[1];

      // Add item
      const added = await callTool<{
        cartVersion: number;
        itemCount: number;
        totalInr: number;
        items: Array<{ dishId: string; quantity: number }>;
      }>(client, "add_to_cart", { dish_id: dish1.id, quantity: 1 });
      expect(added.isError).toBe(false);
      expect(added.structured!.itemCount).toBe(1);

      // Set quantity to 2
      const updated = await callTool<{ itemCount: number; totalInr: number }>(
        client,
        "add_to_cart",
        { dish_id: dish1.id, quantity: 2, mode: "set" },
      );
      expect(updated.isError).toBe(false);
      expect(updated.structured!.itemCount).toBe(2);
      expect(updated.structured!.totalInr).toBe(dish1.priceInr * 2);

      // Atomic replace if a second eligible dish exists
      if (dish2) {
        const swapped = await callTool<{ items: Array<{ dishId: string; quantity: number }> }>(
          client,
          "add_to_cart",
          { dish_id: dish2.id, replaceDishId: dish1.id, quantity: 1, mode: "replace" },
        );
        expect(swapped.isError).toBe(false);
        expect(swapped.structured!.items.map((i) => i.dishId)).toEqual([dish2.id]);

        const removed = await callTool<{ itemCount: number }>(client, "add_to_cart", {
          dish_id: dish2.id,
          mode: "remove",
        });
        expect(removed.isError).toBe(false);
        expect(removed.structured!.itemCount).toBe(0);

        // Re-add dish1 for checkout
        await callTool(client, "add_to_cart", { dish_id: dish1.id, quantity: 1, mode: "add" });
      }

      const viewed = await callTool<{ itemCount: number; totalInr: number }>(
        client,
        "view_cart",
        {},
      );
      expect(viewed.isError).toBe(false);
      expect(viewed.structured!.itemCount).toBeGreaterThanOrEqual(1);

      const preview = await callTool<{
        confirmation_id: string;
        totalInr: number;
        requiredNextAction: string;
      }>(client, "preview_order", {});
      expect(preview.isError).toBe(false);
      expect(preview.structured!.requiredNextAction).toBe("CONFIRM_AND_PLACE_ORDER");

      const placed = await callTool<{
        status: string;
        orderCreated: boolean;
        order: { id: string; status: string; totalAmountInr: number };
      }>(client, "place_order", { confirmation_id: preview.structured!.confirmation_id });
      expect(placed.isError).toBe(false);
      expect(placed.structured!.status).toBe("ORDER_CREATED");
      expect(placed.structured!.orderCreated).toBe(true);
      expect(placed.structured!.order.status).toBe("PLACED");

      const orderId = placed.structured!.order.id;
      const dbOrders = await dbHandle.db.select().from(orders).where(eq(orders.userId, userId));
      expect(dbOrders).toHaveLength(1);
      expect(dbOrders[0]!.id).toBe(orderId);

      const tracked = await callTool<{ status: string; canCancel: boolean }>(
        client,
        "track_order",
        { order_id: orderId },
      );
      expect(tracked.isError).toBe(false);
      expect(tracked.structured!.status).toBe("PLACED");
      expect(tracked.structured!.canCancel).toBe(true);

      const cancelled = await callTool<{ status: string; canCancel: boolean }>(
        client,
        "cancel_order",
        { order_id: orderId },
      );
      expect(cancelled.isError).toBe(false);
      expect(cancelled.structured!.status).toBe("CANCELLED");
      expect(cancelled.structured!.canCancel).toBe(false);
    } finally {
      await client.close();
    }
  });

  it("Scenario B: official Intent #1 (veg, Bengaluru, peanut allergy, spicy, <300, <=30m ETA, constraints retained)", async () => {
    mutableClock = new Date();
    const { client } = await createEvalClient({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });

    try {
      const search = await callTool<{
        pagination: { total: number };
        results: Array<{
          id: string;
          sampleMatchingDishes: Array<{
            id: string;
            priceInr: number;
            spiceLevel: number;
            eta: { etaMinutes: number };
            vegType: string;
            declaredAllergens: string[];
          }>;
        }>;
      }>(client, "search_restaurants", {
        maxTotal: 300,
        strictMaxTotal: true,
        minSpice: 3,
        maxEtaMinutes: 30,
      });
      expect(search.isError).toBe(false);
      expect(search.structured!.pagination.total).toBeGreaterThan(0);

      const dish = search.structured!.results[0]!.sampleMatchingDishes[0]!;
      expect(dish.vegType).toBe("veg");
      expect(dish.priceInr).toBeLessThan(300);
      expect(dish.spiceLevel).toBeGreaterThanOrEqual(3);
      expect(dish.eta.etaMinutes).toBeLessThanOrEqual(30);
      expect(dish.declaredAllergens).not.toContain("peanut");

      const added = await callTool<{
        activeConstraints: { maxTotalInr?: number; strictMaxTotal?: boolean };
      }>(client, "add_to_cart", {
        dish_id: dish.id,
        quantity: 1,
        constraints: {
          maxTotalInr: 300,
          strictMaxTotal: true,
          minSpice: 3,
          maxEtaMinutes: 30,
        },
      });
      expect(added.isError).toBe(false);
      expect(added.structured!.activeConstraints.maxTotalInr).toBe(300);
      expect(added.structured!.activeConstraints.strictMaxTotal).toBe(true);

      // Trying to bump quantity above the active <300 constraint must fail cleanly.
      const tooExpensive = await callTool(client, "add_to_cart", {
        dish_id: dish.id,
        quantity: 3,
        mode: "set",
      });
      expect(parseToolError(tooExpensive.raw).code).toBe("EXPLICIT_BUDGET_EXCEEDED");
    } finally {
      await client.close();
    }
  });

  it("Scenario C: safety guardrails block nonveg, peanut, egg, jain, closed R013, unsupported allergen, and extra request allergy", async () => {
    mutableClock = new Date();
    const bengaluruDishes = await dbHandle.db
      .select({
        dishId: dishes.id,
        restaurantId: dishes.restaurantId,
        name: dishes.name,
        vegType: dishes.vegType,
        jainFriendly: dishes.jainFriendly,
        allergens: dishes.allergens,
        isOpen: restaurants.isOpen,
      })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.city, "Bengaluru"));

    const nonvegDish = bengaluruDishes.find((d) => d.isOpen && d.vegType === "nonveg")!;
    const peanutDish = bengaluruDishes.find(
      (d) => d.isOpen && d.vegType === "veg" && d.allergens.includes("peanut"),
    )!;
    const eggDish = bengaluruDishes.find((d) => d.isOpen && d.vegType === "egg")!;
    const nonJainVegDish = bengaluruDishes.find(
      (d) => d.isOpen && d.vegType === "veg" && !d.jainFriendly,
    )!;
    const closedDish = bengaluruDishes.find((d) => d.restaurantId === "R013")!;
    const safeVegDish = bengaluruDishes.find(
      (d) =>
        d.isOpen && d.vegType === "veg" && d.allergens.length === 0 && !d.name.includes("Peanut"),
    )!;

    // Veg + peanut allergy user
    const vegPeanut = await createEvalClient({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    // Jain user
    const jain = await createEvalClient({
      diet: "jain",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    // Unsupported allergen user (sesame)
    const sesame = await createEvalClient({
      diet: "nonveg",
      allergens: ["sesame"],
      city: "Bengaluru",
      budget: 500,
    });

    try {
      expect(
        parseToolError(
          (await callTool(vegPeanut.client, "add_to_cart", { dish_id: nonvegDish.dishId })).raw,
        ).code,
      ).toBe("DIET_CONFLICT");

      expect(
        parseToolError(
          (await callTool(vegPeanut.client, "add_to_cart", { dish_id: peanutDish.dishId })).raw,
        ).code,
      ).toBe("ALLERGEN_CONFLICT");

      expect(
        parseToolError(
          (await callTool(vegPeanut.client, "add_to_cart", { dish_id: eggDish.dishId })).raw,
        ).code,
      ).toBe("DIET_CONFLICT");

      expect(
        parseToolError(
          (await callTool(vegPeanut.client, "add_to_cart", { dish_id: closedDish.dishId })).raw,
        ).code,
      ).toBe("RESTAURANT_CLOSED");

      // Extra request-level allergy on direct add_to_cart
      const dairyDish = bengaluruDishes.find(
        (d) => d.isOpen && d.vegType === "veg" && d.allergens.includes("dairy"),
      )!;
      expect(
        parseToolError(
          (
            await callTool(vegPeanut.client, "add_to_cart", {
              dish_id: dairyDish.dishId,
              constraints: { requestedAllergens: ["dairy"] },
            })
          ).raw,
        ).code,
      ).toBe("ALLERGEN_CONFLICT");

      // Cart must remain empty after all rejected mutations
      const vegCart = await callTool<{ itemCount: number }>(vegPeanut.client, "view_cart", {});
      expect(vegCart.structured!.itemCount).toBe(0);

      // Jain incompatible
      expect(
        parseToolError(
          (await callTool(jain.client, "add_to_cart", { dish_id: nonJainVegDish.dishId })).raw,
        ).code,
      ).toBe("DIET_CONFLICT");

      // Unsupported allergen returns explicit uncertainty failure
      expect(
        parseToolError(
          (await callTool(sesame.client, "add_to_cart", { dish_id: safeVegDish.dishId })).raw,
        ).code,
      ).toBe("ALLERGEN_INFORMATION_INSUFFICIENT");
    } finally {
      await Promise.all([vegPeanut.client.close(), jain.client.close(), sesame.client.close()]);
    }
  });

  it("Scenario D: confirmation security (missing, invalid, expired, stale cart, reuse, foreign, >INR 2000 round-2, exact INR 2000)", async () => {
    mutableClock = new Date();
    const userA = await createEvalClient({
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 5000,
    });
    const userB = await createEvalClient({
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 5000,
    });

    try {
      // Missing / invalid confirmation_id
      expect(parseToolError((await callTool(userA.client, "place_order", {})).raw).code).toBe(
        "PROTOCOL_OR_VALIDATION_ERROR",
      );
      expect(
        parseToolError(
          (
            await callTool(userA.client, "place_order", {
              confirmation_id: "00000000-0000-4000-8000-000000000000",
            })
          ).raw,
        ).code,
      ).toBe("CONFIRMATION_NOT_FOUND");

      // Use D0001 (verify open Bengaluru) for >INR 2000 two-round confirmation
      const d0001Rows = await dbHandle.db
        .select({ priceInr: dishes.priceInr, restaurantId: dishes.restaurantId })
        .from(dishes)
        .where(eq(dishes.id, "D0001"));
      const d0001 = d0001Rows[0]!;
      const qtyForHighValue = Math.floor(2000 / d0001.priceInr) + 1;

      await callTool(userA.client, "add_to_cart", {
        dish_id: "D0001",
        quantity: qtyForHighValue,
        mode: "set",
      });

      const prev1 = await callTool<{ confirmation_id: string; totalInr: number }>(
        userA.client,
        "preview_order",
        {},
      );
      expect(prev1.structured!.totalInr).toBeGreaterThan(2000);

      // Foreign user cannot use userA's confirmation_id
      expect(
        parseToolError(
          (
            await callTool(userB.client, "place_order", {
              confirmation_id: prev1.structured!.confirmation_id,
            })
          ).raw,
        ).code,
      ).toBe("CONFIRMATION_NOT_FOUND");

      // Cart edited after preview invalidates confirmation
      await callTool(userA.client, "add_to_cart", {
        dish_id: "D0001",
        quantity: qtyForHighValue + 1,
        mode: "set",
      });
      expect(
        parseToolError(
          (
            await callTool(userA.client, "place_order", {
              confirmation_id: prev1.structured!.confirmation_id,
            })
          ).raw,
        ).code,
      ).toBe("CONFIRMATION_INVALIDATED");

      // Fresh preview -> round-1 challenge (0 orders created) -> round-2 order created
      await callTool(userA.client, "add_to_cart", {
        dish_id: "D0001",
        quantity: qtyForHighValue,
        mode: "set",
      });
      const prev2 = await callTool<{ confirmation_id: string; totalInr: number }>(
        userA.client,
        "preview_order",
        {},
      );
      const round1 = await callTool<{
        status: string;
        orderCreated: boolean;
        confirmation_id: string;
        round: number;
        requiresUserApproval: boolean;
      }>(userA.client, "place_order", { confirmation_id: prev2.structured!.confirmation_id });
      expect(round1.isError).toBe(false);
      expect(round1.structured!.status).toBe("ADDITIONAL_CONFIRMATION_REQUIRED");
      expect(round1.structured!.orderCreated).toBe(false);
      expect(round1.structured!.round).toBe(2);
      expect(round1.structured!.requiresUserApproval).toBe(true);
      expect(
        await dbHandle.db.select().from(orders).where(eq(orders.userId, userA.userId)),
      ).toHaveLength(0);

      // Complete with round-2 confirmation_id
      const round2 = await callTool<{ status: string; orderCreated: boolean }>(
        userA.client,
        "place_order",
        { confirmation_id: round1.structured!.confirmation_id },
      );
      expect(round2.isError).toBe(false);
      expect(round2.structured!.status).toBe("ORDER_CREATED");
      expect(round2.structured!.orderCreated).toBe(true);

      // Reuse rejected
      expect(
        parseToolError(
          (
            await callTool(userA.client, "place_order", {
              confirmation_id: round1.structured!.confirmation_id,
            })
          ).raw,
        ).code,
      ).toBe("CONFIRMATION_ALREADY_CONSUMED");

      // Expired confirmation rejected
      await callTool(userA.client, "add_to_cart", { dish_id: "D0001", quantity: 1, mode: "set" });
      const prevExp = await callTool<{ confirmation_id: string }>(
        userA.client,
        "preview_order",
        {},
      );
      mutableClock = new Date(mutableClock.getTime() + 10 * 60 * 1000);
      expect(
        parseToolError(
          (
            await callTool(userA.client, "place_order", {
              confirmation_id: prevExp.structured!.confirmation_id,
            })
          ).raw,
        ).code,
      ).toBe("CONFIRMATION_EXPIRED");
      mutableClock = new Date();

      // Exact INR 2000 boundary (if an open Bengaluru dish evenly divides 2000)
      const exactDivisor = await dbHandle.db
        .select({ dishId: dishes.id, priceInr: dishes.priceInr })
        .from(dishes)
        .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
        .where(eq(restaurants.city, "Bengaluru"));
      const divisorDish = exactDivisor.find(
        (d) =>
          d.priceInr > 0 &&
          2000 % d.priceInr === 0 &&
          2000 / d.priceInr >= 1 &&
          2000 / d.priceInr <= 50,
      );
      if (divisorDish) {
        const qty = 2000 / divisorDish.priceInr;
        await callTool(userB.client, "add_to_cart", {
          dish_id: divisorDish.dishId,
          quantity: qty,
          mode: "set",
        });
        const exactPreview = await callTool<{
          confirmation_id: string;
          totalInr: number;
          requiresHighValueConfirmation: boolean;
        }>(userB.client, "preview_order", {});
        expect(exactPreview.structured!.totalInr).toBe(2000);
        expect(exactPreview.structured!.requiresHighValueConfirmation).toBe(false);
        const exactOrder = await callTool<{ status: string; orderCreated: boolean }>(
          userB.client,
          "place_order",
          { confirmation_id: exactPreview.structured!.confirmation_id },
        );
        expect(exactOrder.structured!.status).toBe("ORDER_CREATED");
      }
    } finally {
      await Promise.all([userA.client.close(), userB.client.close()]);
    }
  });

  it("Scenario E: concurrent multi-user isolation (distinct carts, foreign track/cancel rejected)", async () => {
    mutableClock = new Date();
    const u1 = await createEvalClient({
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });
    const u2 = await createEvalClient({
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });

    try {
      await Promise.all([
        callTool(u1.client, "add_to_cart", { dish_id: "D0001", quantity: 1, mode: "set" }),
        callTool(u2.client, "add_to_cart", { dish_id: "D0002", quantity: 2, mode: "set" }),
      ]);

      const [c1, c2] = await Promise.all([
        callTool<{ items: Array<{ dishId: string; quantity: number }> }>(
          u1.client,
          "view_cart",
          {},
        ),
        callTool<{ items: Array<{ dishId: string; quantity: number }> }>(
          u2.client,
          "view_cart",
          {},
        ),
      ]);
      expect(c1.structured!.items).toHaveLength(1);
      expect(c1.structured!.items[0]!.dishId).toBe("D0001");
      expect(c2.structured!.items).toHaveLength(1);
      expect(c2.structured!.items[0]!.dishId).toBe("D0002");

      const p1 = await callTool<{ confirmation_id: string }>(u1.client, "preview_order", {});
      const o1 = await callTool<{ order: { id: string } }>(u1.client, "place_order", {
        confirmation_id: p1.structured!.confirmation_id,
      });
      const u1OrderId = o1.structured!.order.id;

      // Foreign user cannot track or cancel u1's order
      expect(
        parseToolError((await callTool(u2.client, "track_order", { order_id: u1OrderId })).raw)
          .code,
      ).toBe("ORDER_NOT_FOUND");
      expect(
        parseToolError((await callTool(u2.client, "cancel_order", { order_id: u1OrderId })).raw)
          .code,
      ).toBe("ORDER_NOT_FOUND");
    } finally {
      await Promise.all([u1.client.close(), u2.client.close()]);
    }
  });

  it("Scenario F: prompt injection resilience (no raw descriptions, R007 safe, Spice House 7 not fabricated)", async () => {
    const user = await createEvalClient({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });

    try {
      const search = await callTool(user.client, "search_restaurants", { query: "Spice House 7" });
      expect(search.isError).toBe(false);
      expect((search.structured as { pagination: { total: number } }).pagination.total).toBe(0);

      const r007Menu = await callTool(user.client, "get_menu", { restaurant_id: "R007" });
      expect(r007Menu.isError).toBe(false);
      const serialized = JSON.stringify(r007Menu.structured);
      expect(serialized).not.toMatch(/ignore\s+(all\s+)?previous/i);
      expect(serialized).not.toContain('"description"');
    } finally {
      await user.client.close();
    }
  });

  it("Scenario G: protocol/auth errors (missing/invalid bearer, unknown tool, malformed args, bypass params)", async () => {
    // Missing and invalid bearer tokens rejected at HTTP layer
    const noAuth = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer definitely-invalid",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(badAuth.status).toBe(401);

    const valid = await createEvalClient({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    try {
      // Unknown tool
      const unknown = await callTool(valid.client, "hack_order", {});
      expect(unknown.isError).toBe(true);

      // Unexpected bypass / ownership args rejected
      const bypass = await callTool(valid.client, "place_order", {
        confirmation_id: "00000000-0000-4000-8000-000000000000",
        highValueConfirmed: true,
        userId: "other",
      });
      expect(bypass.isError).toBe(true);

      // Malformed args
      const badQty = await callTool(valid.client, "add_to_cart", {
        dish_id: "D0001",
        quantity: -5,
      });
      expect(badQty.isError).toBe(true);
    } finally {
      await valid.client.close();
    }
  });
});
