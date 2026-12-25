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
  user,
} from "@twiggy/db";
import { MCP_TOOL_NAMES } from "@twiggy/shared";
import { createApp } from "../app.js";
import {
  createDrizzleEvalTokenRepository,
  createEvalTokenService,
} from "../auth/eval-token-service.js";
import { createDrizzleProfileRepository, createProfileService } from "../auth/profile-service.js";
import { createCartService } from "../commerce/cart-service.js";
import { createDrizzleCatalogueRepository } from "../commerce/catalogue-repository.js";
import { createCatalogueService } from "../commerce/catalogue-service.js";
import { createCheckoutOrderService } from "../commerce/checkout-order-service.js";
import { parseRuntimeEnv } from "../config/env.js";
import { assertIsolatedTestDatabaseUrl } from "../integration/test-db-guard.js";

/**
 * Repeatable MCP smoke test (`pnpm mcp:smoke`).
 *
 * Strictly guarded by `assertIsolatedTestDatabaseUrl` (never touches production).
 * Connects a real @modelcontextprotocol/sdk StreamableHTTPClientTransport to an
 * ephemeral local server, verifies initialization, exact 8 tools, standard flow,
 * and >INR 2,000 two-round confirmation. Never prints raw tokens or credentials.
 */
async function main(): Promise<void> {
  loadRootEnv();
  const isolatedUrl = assertIsolatedTestDatabaseUrl({
    TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
    DATABASE_URL: process.env.DATABASE_URL,
    DIRECT_URL: process.env.DIRECT_URL,
  });

  const env = parseRuntimeEnv({
    ...process.env,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: isolatedUrl,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? crypto.randomBytes(32).toString("hex"),
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "http://localhost:4000",
    WEB_ORIGIN: process.env.WEB_ORIGIN ?? "http://localhost:3000",
  });

  const dbHandle = createDbClient(env.DATABASE_URL, { max: 4 });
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
  });
  const checkoutOrderService = createCheckoutOrderService({
    db: dbHandle.db,
    catalogueRepo,
    deliverySpeedKmph: env.DELIVERY_SPEED_KMPH,
    confirmationTtlSeconds: env.CONFIRMATION_TTL_SECONDS,
  });

  const app = createApp({
    env,
    getSession: async () => null,
    evalTokenService,
    profileService,
    catalogueService,
    cartService,
    checkoutOrderService,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const createdUserIds: string[] = [];

  try {
    const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: "nonveg",
        allergens: [],
        city: "Bengaluru",
        budget: 5000,
      }),
    });
    if (tokenRes.status !== 201) {
      throw new Error(`Expected 201 from /api/eval/token, got ${tokenRes.status}`);
    }
    const { token } = (await tokenRes.json()) as { token: string };

    const profRes = await fetch(`${baseUrl}/api/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const profJson = (await profRes.json()) as { profile: { userId: string } };
    createdUserIds.push(profJson.profile.userId);

    const client = new Client({ name: "twiggy-mcp-smoke", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });

    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      const toolNames = tools.map((t) => t.name).sort();
      const expected = [...MCP_TOOL_NAMES].sort();
      if (JSON.stringify(toolNames) !== JSON.stringify(expected)) {
        throw new Error(`Tool mismatch: got ${toolNames.join(", ")}`);
      }

      // 1. Standard flow
      const search = await client.callTool({
        name: "search_restaurants",
        arguments: { maxPrice: 400, limit: 3 },
      });
      const searchData = search.structuredContent as { pagination: { total: number } };

      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1, mode: "set" },
      });
      const stdPreview = (await client.callTool({ name: "preview_order", arguments: {} }))
        .structuredContent as { confirmation_id: string; totalInr: number };
      const stdPlaced = (
        await client.callTool({
          name: "place_order",
          arguments: { confirmation_id: stdPreview.confirmation_id },
        })
      ).structuredContent as { status: string; order: { id: string } };
      const cancelled = (
        await client.callTool({
          name: "cancel_order",
          arguments: { order_id: stdPlaced.order.id },
        })
      ).structuredContent as { status: string };

      // 2. High-value (>INR 2,000) two-round flow
      const [d0001] = await dbHandle.db
        .select({ priceInr: dishes.priceInr })
        .from(dishes)
        .where(eq(dishes.id, "D0001"));
      const highQty = Math.floor(2000 / d0001!.priceInr) + 1;
      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: highQty, mode: "set" },
      });
      const hvPreview = (await client.callTool({ name: "preview_order", arguments: {} }))
        .structuredContent as { confirmation_id: string; totalInr: number };
      const hvRound1 = (
        await client.callTool({
          name: "place_order",
          arguments: { confirmation_id: hvPreview.confirmation_id },
        })
      ).structuredContent as { status: string; orderCreated: boolean; confirmation_id: string };
      const hvRound2 = (
        await client.callTool({
          name: "place_order",
          arguments: { confirmation_id: hvRound1.confirmation_id },
        })
      ).structuredContent as { status: string; orderCreated: boolean };

      console.log(
        JSON.stringify(
          {
            smoke: "ok",
            transport: "streamable-http-stateless",
            toolsCount: toolNames.length,
            toolNames,
            searchMatches: searchData.pagination.total,
            standardOrderStatus: stdPlaced.status,
            standardCancelStatus: cancelled.status,
            highValueTotalInr: hvPreview.totalInr,
            highValueRound1Status: hvRound1.status,
            highValueRound1OrderCreated: hvRound1.orderCreated,
            highValueRound2Status: hvRound2.status,
            highValueRound2OrderCreated: hvRound2.orderCreated,
          },
          null,
          2,
        ),
      );
    } finally {
      await client.close();
    }
  } finally {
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
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await dbHandle.close();
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : "MCP smoke test failed");
  process.exit(1);
});
