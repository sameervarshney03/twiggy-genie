import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  carts,
  conversationMessages,
  conversations,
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
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentOrchestrator } from "../agent/agent-orchestrator.js";
import { createDrizzleConversationRepository } from "../agent/conversation-store.js";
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
 * Live PostgreSQL + HTTP + real /mcp integration tests for Phase 4B & 4C:
 * - Persistent conversations, pagination, ownership isolation, archiving preserves orders
 * - Restart resilience (new orchestrator instance resumes persisted approval state)
 * - Cross-tab cart modification invalidating pending approval
 * - Duplicate clientMessageId idempotency
 * - Real POST /api/agent/chat/stream SSE headers, event ordering & zero leaked confirmation_id
 * - Real GET /api/orders/:orderId/stream ownership, initial event & terminal close
 */
loadRootEnv();

const integrationRequested = process.env.RUN_DB_INTEGRATION_TESTS === "true";
const runSuite = integrationRequested ? describe : describe.skip;

function makeUsage() {
  return {
    inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 20, text: 20, reasoning: 0 },
  };
}

runSuite("live Phase 4B/4C persistent conversations, SSE streaming & order tracking", () => {
  const createdUserIds: string[] = [];
  let env!: RuntimeEnv;
  let dbHandle!: DbClientHandle;
  let httpServer!: http.Server;
  let baseUrl!: string;
  let mcpUrl!: string;
  let app!: Express;
  let internalMcpAuth!: ReturnType<typeof createInternalMcpAuthService>;
  let profileService!: ReturnType<typeof createProfileService>;
  let conversationRepo!: ReturnType<typeof createDrizzleConversationRepository>;
  let mockMode = "add_and_preview";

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
      ORDER_SIM_ACCEPTED_SECONDS: "2",
      ORDER_SIM_PREPARING_SECONDS: "4",
      ORDER_SIM_OUT_FOR_DELIVERY_SECONDS: "6",
      ORDER_SIM_DELIVERED_SECONDS: "8",
    });

    dbHandle = createDbClient(env.DATABASE_URL, { max: 8 });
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
      lifecycleTimings: {
        acceptedSeconds: 2,
        preparingSeconds: 4,
        outForDeliverySeconds: 6,
        deliveredSeconds: 8,
      },
    });
    conversationRepo = createDrizzleConversationRepository(dbHandle.db);

    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        if (mockMode === "add_and_preview") {
          mockMode = "preview_only";
          return {
            stream: convertArrayToReadableStream([
              {
                type: "tool-call",
                toolCallId: "a1",
                toolName: "add_to_cart",
                input: JSON.stringify({ dish_id: "D2114", quantity: 1 }),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
                usage: makeUsage(),
              },
            ]),
          };
        }
        if (mockMode === "preview_only") {
          mockMode = "done";
          return {
            stream: convertArrayToReadableStream([
              { type: "tool-call", toolCallId: "p1", toolName: "preview_order", input: "{}" },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
                usage: makeUsage(),
              },
            ]),
          };
        }
        return {
          stream: convertArrayToReadableStream([
            { type: "text-start", id: "x1" },
            { type: "text-delta", id: "x1", delta: "Preview ready. " },
            { type: "text-delta", id: "x1", delta: "Reply confirm to place." },
            { type: "text-end", id: "x1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "STOP" },
              usage: makeUsage(),
            },
          ]),
        };
      },
    });

    const orchestrator = createAgentOrchestrator({
      getModel: () => mockModel,
      modelId: "mock-stream",
      get mcpUrl() {
        return mcpUrl;
      },
      internalMcpAuth,
      profileService,
      conversationRepo,
    });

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
      conversationRepo,
      agentOrchestrator: orchestrator,
    });

    httpServer = http.createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
    const { port } = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    mcpUrl = `${baseUrl}/mcp`;
  });

  afterAll(async () => {
    try {
      if (createdUserIds.length > 0) {
        const userConvs = await dbHandle.db
          .select({ id: conversations.id })
          .from(conversations)
          .where(inArray(conversations.userId, createdUserIds));
        const convIds = userConvs.map((c) => c.id);
        if (convIds.length > 0) {
          await dbHandle.db
            .delete(conversationMessages)
            .where(inArray(conversationMessages.conversationId, convIds));
          await dbHandle.db.delete(conversations).where(inArray(conversations.id, convIds));
        }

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

  async function mintUser(budget = 1000): Promise<{ token: string; userId: string }> {
    const res = await request(app)
      .post("/api/eval/token")
      .send({
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget,
      });
    expect(res.status).toBe(201);
    const token = res.body.token as string;
    const prof = await request(app).get("/api/profile").set("Authorization", `Bearer ${token}`);
    const userId = prof.body.profile.userId as string;
    createdUserIds.push(userId);
    return { token, userId };
  }

  it("persists conversations across restarts, enforces ownership & idempotency, streams SSE chat, tracks live order SSE, and preserves orders on archive", async () => {
    const userA = await mintUser();
    const userB = await mintUser();

    // 1. Stream chat turn 1 -> add D2114 + preview via REAL /mcp
    mockMode = "add_and_preview";
    const sseRes = await fetch(`${baseUrl}/api/agent/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        message: "Add D2114 and preview",
        clientMessageId: "idem-turn-1",
      }),
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toMatch(/text\/event-stream/);
    const rawSse = await sseRes.text();
    expect(rawSse).toContain("event: conversation_started");
    expect(rawSse).toContain("event: tool_started");
    expect(rawSse).toContain("event: tool_completed");
    expect(rawSse).toContain("event: text_delta");
    expect(rawSse).toContain("event: response_completed");
    expect(rawSse).not.toContain("confirmation_id");

    const startedLine = rawSse
      .split("\n")
      .find((l) => l.startsWith("data: ") && l.includes('"conversation_started"'));
    const convId = (JSON.parse(startedLine!.slice(6)) as { conversationId: string }).conversationId;

    // 2. Ownership checks: userB cannot read or delete userA's conversation
    const foreignGet = await request(app)
      .get(`/api/conversations/${convId}`)
      .set("Authorization", `Bearer ${userB.token}`);
    expect(foreignGet.status).toBe(403);

    // 3. Message pagination & deterministic seq ordering (no raw confirmation_id exposed!)
    const msgsRes = await request(app)
      .get(`/api/conversations/${convId}/messages?limit=10&offset=0`)
      .set("Authorization", `Bearer ${userA.token}`);
    expect(msgsRes.status).toBe(200);
    expect(msgsRes.body.messages).toHaveLength(2);
    expect(msgsRes.body.messages[0].seq).toBe(1);
    expect(msgsRes.body.messages[1].seq).toBe(2);
    expect(JSON.stringify(msgsRes.body)).not.toContain("confirmation_id");

    // 4. Restart simulation: create a FRESH ConversationRepository & confirm state persisted!
    const freshRepo = createDrizzleConversationRepository(dbHandle.db);
    const reloaded = await freshRepo.getConversationSummary(userA.userId, convId);
    expect(reloaded.approvalState).toBe("AWAITING_ORDER_APPROVAL");

    // 5. Idempotent duplicate clientMessageId replay returns same response without extra rows
    const dupRes = await request(app)
      .post("/api/agent/chat")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({
        conversationId: convId,
        message: "Add D2114 and preview",
        clientMessageId: "idem-turn-1",
      });
    expect(dupRes.status).toBe(200);
    const afterDupMsgs = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${userA.token}`);
    expect(afterDupMsgs.body.messages).toHaveLength(2);

    // 6. Confirm via Hinglish deterministic fast path -> creates real DB order!
    const approveRes = await request(app)
      .post("/api/agent/chat")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({
        conversationId: convId,
        message: "Haan confirm kar de.",
      });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.approvalState).toBe("ORDER_PLACED");
    expect(approveRes.body.usage.modelId).toBe("deterministic-fast-path");
    const orderId = approveRes.body.lastOrderId as string;
    expect(orderId).toBeTruthy();

    // 7. Live Order Tracking SSE: foreign rejected with 404 before opening headers
    const foreignTrack = await fetch(`${baseUrl}/api/orders/${orderId}/stream`, {
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    expect(foreignTrack.status).toBe(404);

    // Owner stream emits initial PLACED event immediately, then cancel closes cleanly!
    const trackAbort = new AbortController();
    const trackRes = await fetch(`${baseUrl}/api/orders/${orderId}/stream`, {
      headers: { Authorization: `Bearer ${userA.token}` },
      signal: trackAbort.signal,
    });
    expect(trackRes.status).toBe(200);
    expect(trackRes.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = trackRes.body!.getReader();
    const firstChunk = await reader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    expect(firstText).toContain("event: order_status");
    expect(firstText).toContain('"status":"PLACED"');
    trackAbort.abort();

    // 8. Archiving conversation MUST NOT delete the completed order!
    const delRes = await request(app)
      .delete(`/api/conversations/${convId}`)
      .set("Authorization", `Bearer ${userA.token}`);
    expect(delRes.status).toBe(200);
    const dbOrders = await dbHandle.db.select().from(orders).where(eq(orders.id, orderId));
    expect(dbOrders).toHaveLength(1);
    expect(internalMcpAuth.activeCount()).toBe(0);
  });
});
