import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  carts,
  createDbClient,
  eq,
  inArray,
  loadRootEnv,
  orderConfirmations,
  orderItems,
  orders,
  user,
  type DbClientHandle,
} from "@twiggy/db";
import { MockLanguageModelV4 } from "ai/test";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentOrchestrator } from "../agent/agent-orchestrator.js";
import { createInMemoryConversationStore } from "../agent/conversation-store.js";
import { createInternalMcpAuthService } from "../agent/internal-mcp-auth.js";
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
 * Live integration test connecting AgentOrchestrator (mock LanguageModelV4)
 * to the REAL authenticated `/mcp` Streamable HTTP endpoint and isolated Neon
 * testing branch (`assertIsolatedTestDatabaseUrl`).
 *
 * Verifies:
 * - Real Better Auth web user identity propagates to `/mcp` via short-lived internal
 *   credentials WITHOUT creating synthetic eval user rows.
 * - Full two-turn checkout gate enforces preview -> explicit turn 2 confirm -> DB order.
 * - Internal MCP credentials are revoked immediately after each turn.
 */
loadRootEnv();

const integrationRequested = process.env.RUN_DB_INTEGRATION_TESTS === "true";
const runSuite = integrationRequested ? describe : describe.skip;

function makeUsage() {
  return {
    inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 20, text: 20, reasoning: 0 },
  };
}

runSuite("live Agent -> real /mcp -> isolated Neon integration (mock LLM)", () => {
  const createdUserIds: string[] = [];
  let env!: RuntimeEnv;
  let dbHandle!: DbClientHandle;
  let httpServer!: http.Server;
  let mcpUrl!: string;
  let app!: Express;
  let internalMcpAuth!: ReturnType<typeof createInternalMcpAuthService>;
  let profileService!: ReturnType<typeof createProfileService>;
  let conversationStore!: ReturnType<typeof createInMemoryConversationStore>;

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
    });

    dbHandle = createDbClient(env.DATABASE_URL, { max: 6 });
    const auth = createBetterAuth({ db: dbHandle.db, env });
    const evalTokenService = createEvalTokenService({
      repo: createDrizzleEvalTokenRepository(dbHandle.db),
      ttlSeconds: env.EVAL_TOKEN_TTL_SECONDS,
    });
    internalMcpAuth = createInternalMcpAuthService();
    profileService = createProfileService({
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
    conversationStore = createInMemoryConversationStore();

    app = createApp({
      env,
      authHandler: toNodeHandler(auth),
      getSession: async (req) => {
        const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
        return session ? { userId: session.user.id } : null;
      },
      evalTokenService,
      internalMcpAuth,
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

  it("propagates real Better Auth web user identity to /mcp and enforces two-turn checkout end-to-end", async () => {
    const email = `agent-it-${crypto.randomUUID()}@example.com`;
    const signup = await request(app)
      .post("/api/auth/sign-up/email")
      .set("Origin", env.WEB_ORIGIN)
      .send({ name: "Agent Test User", email, password: "StrongPassword123!" });
    expect(signup.status).toBe(200);
    const cookie = signup.headers["set-cookie"] as unknown as string[];
    const userId = signup.body.user.id as string;
    createdUserIds.push(userId);

    const profUpdate = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], defaultBudgetInr: 1000 });
    expect(profUpdate.status).toBe(200);

    const beforeUsers = await dbHandle.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId));
    expect(beforeUsers).toHaveLength(1);

    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        step += 1;
        if (step === 1) {
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "s1",
                toolName: "add_to_cart",
                input: JSON.stringify({ dish_id: "D2114", quantity: 1 }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
            usage: makeUsage(),
            warnings: [],
          };
        }
        if (step === 2) {
          return {
            content: [
              { type: "tool-call", toolCallId: "p1", toolName: "preview_order", input: "{}" },
            ],
            finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
            usage: makeUsage(),
            warnings: [],
          };
        }
        if (step === 3) {
          return {
            content: [{ type: "text", text: "Preview ready — please reply confirm to place." }],
            finishReason: { unified: "stop", raw: "STOP" },
            usage: makeUsage(),
            warnings: [],
          };
        }
        if (step === 4) {
          return {
            content: [
              { type: "tool-call", toolCallId: "po1", toolName: "place_order", input: "{}" },
            ],
            finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
            usage: makeUsage(),
            warnings: [],
          };
        }
        return {
          content: [{ type: "text", text: "Your order has been placed!" }],
          finishReason: { unified: "stop", raw: "STOP" },
          usage: makeUsage(),
          warnings: [],
        };
      },
    });

    const orch = createAgentOrchestrator({
      getModel: () => model,
      modelId: "mock-gemini",
      mcpUrl,
      internalMcpAuth,
      profileService,
      conversationStore,
    });

    // Turn 1: add D2114 + preview via real /mcp
    const t1 = await orch.chat({ userId, message: "Add Mysore Masala Dosa and preview" });
    expect(t1.status).toBe("approval_required");
    expect(t1.pendingApproval?.totalInr).toBeGreaterThan(0);
    expect(internalMcpAuth.activeCount()).toBe(0);

    // No order created during Turn 1!
    expect(await dbHandle.db.select().from(orders).where(eq(orders.userId, userId))).toHaveLength(
      0,
    );

    // Turn 2: explicit approval places order via real /mcp
    const t2 = await orch.chat({
      userId,
      conversationId: t1.conversationId,
      message: "confirm",
    });
    expect(t2.status).toBe("completed");
    expect(t2.trace.some((e) => e.event === "order_created")).toBe(true);
    expect(internalMcpAuth.activeCount()).toBe(0);

    const dbOrders = await dbHandle.db.select().from(orders).where(eq(orders.userId, userId));
    expect(dbOrders).toHaveLength(1);
    expect(dbOrders[0]!.userId).toBe(userId);
  });
});
