import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  carts,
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
 * Controlled live Gemini + real MCP smoke test (`pnpm agent:smoke`).
 *
 * - Strictly guarded by `assertIsolatedTestDatabaseUrl` (NEVER touches production).
 * - Uses ONLY 2 small synthetic prompts to conserve Gemini free-tier quota:
 *   1. Search request invoking an MCP search tool with grounded results.
 *   2. Vague request ("something nice") producing a clarifying question.
 * - Cleans up the synthetic eval user afterwards and never prints secrets/tokens.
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
    throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is required for pnpm agent:smoke.");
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

  let dynamicMcpUrl = env.MCP_SERVER_URL;

  const agentOrchestrator = createAgentOrchestrator({
    getModel: () =>
      createGeminiLanguageModel({
        apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
        modelId: env.GEMINI_MODEL,
      }),
    modelId: env.GEMINI_MODEL,
    mcpUrl: "http://127.0.0.1:0/mcp",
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

  // Mount app first, then bind ephemeral HTTP listener and wire real loopback MCP URL.
  let boundOrchestrator = agentOrchestrator;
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
    agentOrchestrator: {
      chat: (params) => boundOrchestrator.chat(params),
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  dynamicMcpUrl = `${baseUrl}/mcp`;

  boundOrchestrator = createAgentOrchestrator({
    getModel: () =>
      createGeminiLanguageModel({
        apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
        modelId: env.GEMINI_MODEL,
      }),
    modelId: env.GEMINI_MODEL,
    thinkingLevel: env.GEMINI_THINKING_LEVEL,
    mcpUrl: dynamicMcpUrl,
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

    // Scenario 1: Grounded search through real MCP tool
    const res1 = await fetch(`${baseUrl}/api/agent/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        message: "Find spicy veg food under 300 in 30 minutes",
      }),
    });
    const body1 = (await res1.json()) as Record<string, unknown>;

    // Scenario 2: Vague prompt -> single clarifying question
    const res2 = await fetch(`${baseUrl}/api/agent/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        message: "something nice",
      }),
    });
    const body2 = (await res2.json()) as Record<string, unknown>;

    console.log(
      JSON.stringify(
        {
          smoke: res1.ok && res2.ok ? "ok" : "partial_or_failed",
          modelId: env.GEMINI_MODEL,
          thinkingLevel: env.GEMINI_THINKING_LEVEL,
          internalTokensRemaining: internalMcpAuth.activeCount(),
          scenario1: {
            httpStatus: res1.status,
            status: body1.status,
            messagePreview: String(body1.message ?? "").slice(0, 400),
            recommendationsCount: Array.isArray(body1.recommendations)
              ? body1.recommendations.length
              : 0,
            recommendations: Array.isArray(body1.recommendations)
              ? body1.recommendations.slice(0, 5)
              : [],
            trace: body1.trace,
            usage: body1.usage,
            timings: body1.timings,
            errorDiagnostic: body1.errorDiagnostic,
            latencyMs: body1.latencyMs,
          },
          scenario2: {
            httpStatus: res2.status,
            status: body2.status,
            messagePreview: String(body2.message ?? "").slice(0, 300),
            askedQuestion: String(body2.message ?? "").includes("?"),
            trace: body2.trace,
            usage: body2.usage,
            timings: body2.timings,
            errorDiagnostic: body2.errorDiagnostic,
            latencyMs: body2.latencyMs,
          },
        },
        null,
        2,
      ),
    );
    if (!res1.ok || !res2.ok) {
      process.exitCode = 1;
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
  console.error(err instanceof Error ? err.message : "Agent smoke test failed.");
  process.exit(1);
});
