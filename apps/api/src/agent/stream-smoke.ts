import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  carts,
  conversationMessages,
  conversations,
  createDbClient,
  inArray,
  loadRootEnv,
  orderConfirmations,
  orderItems,
  orders,
  user,
} from "@twiggy/db";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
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
import { parseRuntimeEnv } from "../config/env.js";
import { assertIsolatedTestDatabaseUrl } from "../integration/test-db-guard.js";
import { createAgentOrchestrator } from "./agent-orchestrator.js";
import { createDrizzleConversationRepository } from "./conversation-store.js";
import { createInternalMcpAuthService } from "./internal-mcp-auth.js";
import { createGeminiLanguageModel } from "./provider.js";

/**
 * Repeatable single-prompt LIVE Gemini SSE streaming smoke test (`pnpm agent:stream-smoke`).
 * Uses ONLY 1 real Gemini request to conserve free-tier quota and measures real TTFE/TTFT/total.
 * Strictly guarded by `assertIsolatedTestDatabaseUrl`.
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

  if (!env.GOOGLE_GENERATIVE_AI_API_KEY) {
    throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is required for pnpm agent:stream-smoke.");
  }

  const dbHandle = createDbClient(env.DATABASE_URL, { max: 4 });
  const auth = createBetterAuth({ db: dbHandle.db, env });
  const evalTokenService = createEvalTokenService({
    repo: createDrizzleEvalTokenRepository(dbHandle.db),
    ttlSeconds: env.EVAL_TOKEN_TTL_SECONDS,
  });
  const internalMcpAuth = createInternalMcpAuthService();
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
  const conversationRepo = createDrizzleConversationRepository(dbHandle.db);

  let mcpUrl = env.MCP_SERVER_URL;
  const orchestrator = createAgentOrchestrator({
    getModel: () =>
      createGeminiLanguageModel({
        apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
        modelId: env.GEMINI_MODEL,
      }),
    modelId: env.GEMINI_MODEL,
    thinkingLevel: env.GEMINI_THINKING_LEVEL,
    get mcpUrl() {
      return mcpUrl;
    },
    internalMcpAuth,
    profileService,
    conversationRepo,
    config: {
      maxSteps: env.AGENT_MAX_STEPS,
      maxToolCalls: env.AGENT_MAX_TOOL_CALLS,
      maxOutputTokens: 1024,
      timeoutMs: env.AGENT_TIMEOUT_MS,
    },
  });

  const app = createApp({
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

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  mcpUrl = `${baseUrl}/mcp`;
  const createdUserIds: string[] = [];

  try {
    const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 500,
      }),
    });
    const { token } = (await tokenRes.json()) as { token: string };
    const profRes = await fetch(`${baseUrl}/api/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const profJson = (await profRes.json()) as { profile: { userId: string } };
    createdUserIds.push(profJson.profile.userId);

    const t0 = performance.now();
    const streamRes = await fetch(`${baseUrl}/api/agent/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        message: "300 ke andar kuch spicy veg dikhao",
      }),
    });

    if (!streamRes.ok || !streamRes.body) {
      throw new Error(`Expected SSE 200, got ${streamRes.status}`);
    }

    const reader = streamRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let ttfeMs: number | null = null;
    let ttftMs: number | null = null;
    let deltaCount = 0;
    let textPreview = "";
    const eventTypes: string[] = [];
    let finalUsage: unknown = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
        if (!dataLine) continue;
        const evt = JSON.parse(dataLine.slice(6)) as {
          event: string;
          payload: Record<string, unknown>;
        };
        const elapsed = Math.round(performance.now() - t0);
        if (ttfeMs === null) ttfeMs = elapsed;
        eventTypes.push(evt.event);
        if (evt.event === "text_delta" && typeof evt.payload.delta === "string") {
          if (ttftMs === null) ttftMs = elapsed;
          deltaCount += 1;
          if (textPreview.length < 280) textPreview += evt.payload.delta;
        }
        if (evt.event === "usage") {
          finalUsage = evt.payload;
        }
      }
    }

    console.log(
      JSON.stringify(
        {
          streamSmoke:
            eventTypes.includes("response_completed") &&
            eventTypes.includes("text_delta") &&
            !eventTypes.includes("error")
              ? "ok"
              : "incomplete_or_failed",
          modelId: env.GEMINI_MODEL,
          thinkingLevel: env.GEMINI_THINKING_LEVEL,
          ttfeMs,
          ttftMs,
          totalMs: Math.round(performance.now() - t0),
          textDeltaChunks: deltaCount,
          eventTypes,
          textPreview: textPreview.slice(0, 280),
          usage: finalUsage,
          internalTokensRemaining: internalMcpAuth.activeCount(),
        },
        null,
        2,
      ),
    );
  } finally {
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
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await dbHandle.close();
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : "Agent stream smoke failed.");
  process.exit(1);
});
