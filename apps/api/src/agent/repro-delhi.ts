import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  conversationMessages,
  conversations,
  createDbClient,
  inArray,
  loadRootEnv,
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
 * Controlled live Gemini reproduction for the reported Delhi nonveg flow:
 *   Turn 1: "i want something spicy which is good for health"
 *   Turn 2: "show me food" (same conversationId)
 *
 * Uses the isolated Neon testing branch and cleans up created rows in `finally`.
 * Prints sanitized diagnostics only — never credentials or tokens.
 */
loadRootEnv();

async function main() {
  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  const modelId = process.env.GEMINI_MODEL;
  if (!apiKey || !modelId) {
    throw new Error("Missing GOOGLE_GENERATIVE_AI_API_KEY or GEMINI_MODEL in .env");
  }

  const isolatedTestDbUrl = assertIsolatedTestDatabaseUrl({
    TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
    DATABASE_URL: process.env.DATABASE_URL,
    DIRECT_URL: process.env.DIRECT_URL,
  });

  const env = parseRuntimeEnv({
    ...process.env,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: isolatedTestDbUrl,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? crypto.randomBytes(32).toString("hex"),
  });

  const dbHandle = createDbClient(env.DATABASE_URL, { max: 6 });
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
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const mcpUrl = `http://127.0.0.1:${port}/mcp`;

  let userId: string | null = null;
  let convId: string | null = null;

  try {
    const token = await evalTokenService.issueEvalToken({
      city: "Delhi",
      diet: "nonveg",
      allergens: [],
      budget: 500,
    });
    const verified = await evalTokenService.verifyBearerToken(token);
    userId = verified.userId;

    const model = createGeminiLanguageModel({
      apiKey,
      modelId,
      thinkingLevel: env.GEMINI_THINKING_LEVEL,
    });
    const orchestrator = createAgentOrchestrator({
      getModel: () => model,
      modelId,
      thinkingLevel: env.GEMINI_THINKING_LEVEL,
      mcpUrl,
      internalMcpAuth,
      profileService,
      conversationRepo,
    });

    const t1 = await orchestrator.chat({
      userId,
      message: "i want something spicy which is good for health",
    });
    convId = t1.conversationId;

    const t2 = await orchestrator.chat({
      userId,
      conversationId: convId,
      message: "show me food",
    });

    console.log(
      JSON.stringify(
        {
          modelId,
          thinkingLevel: env.GEMINI_THINKING_LEVEL,
          profile: { city: "Delhi", diet: "nonveg", budget: 500 },
          conversationId: convId,
          internalTokensRemaining: internalMcpAuth.activeCount(),
          turns: [
            {
              turn: 1,
              user: "i want something spicy which is good for health",
              status: t1.status,
              message: t1.message,
              responseSource: t1.usage.responseSource,
              modelStepCount: t1.usage.modelStepCount,
              toolCalls: t1.trace
                .filter(
                  (x) => x.tool && (x.event === "tool_completed" || x.event === "tool_failed"),
                )
                .map((x) => ({
                  tool: x.tool,
                  status: x.status,
                  summary: x.summary,
                  ms: x.durationMs,
                })),
              recommendationIds: t1.recommendations.map((r) => r.dishId ?? r.restaurantId),
              recommendations: t1.recommendations.map((r) => ({
                dishId: r.dishId,
                dishName: r.dishName,
                priceInr: r.priceInr,
                etaMinutes: r.etaMinutes,
              })),
              appliedConstraints: t1.recommendations[0]?.appliedConstraints ?? null,
              usage: t1.usage,
              latencyMs: t1.latencyMs,
              timings: t1.timings ?? null,
              streamDiagnostics: t1.streamDiagnostics ?? null,
              errorDiagnostic: t1.errorDiagnostic ?? null,
            },
            {
              turn: 2,
              user: "show me food",
              status: t2.status,
              message: t2.message,
              responseSource: t2.usage.responseSource,
              modelStepCount: t2.usage.modelStepCount,
              toolCalls: t2.trace
                .filter(
                  (x) => x.tool && (x.event === "tool_completed" || x.event === "tool_failed"),
                )
                .map((x) => ({
                  tool: x.tool,
                  status: x.status,
                  summary: x.summary,
                  ms: x.durationMs,
                })),
              recommendationIds: t2.recommendations.map((r) => r.dishId ?? r.restaurantId),
              recommendations: t2.recommendations.map((r) => ({
                dishId: r.dishId,
                dishName: r.dishName,
                priceInr: r.priceInr,
                etaMinutes: r.etaMinutes,
              })),
              appliedConstraints: t2.recommendations[0]?.appliedConstraints ?? null,
              usage: t2.usage,
              latencyMs: t2.latencyMs,
              timings: t2.timings ?? null,
              streamDiagnostics: t2.streamDiagnostics ?? null,
              errorDiagnostic: t2.errorDiagnostic ?? null,
            },
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    if (convId) {
      await dbHandle.db
        .delete(conversationMessages)
        .where(inArray(conversationMessages.conversationId, [convId]))
        .catch(() => {});
      await dbHandle.db
        .delete(conversations)
        .where(inArray(conversations.id, [convId]))
        .catch(() => {});
    }
    if (userId) {
      await dbHandle.db
        .delete(user)
        .where(inArray(user.id, [userId]))
        .catch(() => {});
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await dbHandle.close();
  }
}

main().catch((err) => {
  console.error("repro-delhi failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
