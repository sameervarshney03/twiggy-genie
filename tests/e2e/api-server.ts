import crypto from "node:crypto";
import http from "node:http";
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
  sql,
  user,
} from "@twiggy/db";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { createAgentOrchestrator } from "../../apps/api/src/agent/agent-orchestrator.js";
import { createDrizzleConversationRepository } from "../../apps/api/src/agent/conversation-store.js";
import { createInternalMcpAuthService } from "../../apps/api/src/agent/internal-mcp-auth.js";
import { createApp } from "../../apps/api/src/app.js";
import { createBetterAuth } from "../../apps/api/src/auth/better-auth.js";
import {
  createDrizzleEvalTokenRepository,
  createEvalTokenService,
} from "../../apps/api/src/auth/eval-token-service.js";
import {
  createDrizzleProfileRepository,
  createProfileService,
} from "../../apps/api/src/auth/profile-service.js";
import { createCartService } from "../../apps/api/src/commerce/cart-service.js";
import { createDrizzleCatalogueRepository } from "../../apps/api/src/commerce/catalogue-repository.js";
import { createCatalogueService } from "../../apps/api/src/commerce/catalogue-service.js";
import { createCheckoutOrderService } from "../../apps/api/src/commerce/checkout-order-service.js";
import { parseRuntimeEnv } from "../../apps/api/src/config/env.js";
import { assertIsolatedTestDatabaseUrl } from "../../apps/api/src/integration/test-db-guard.js";

/**
 * Isolated E2E API server for Playwright.
 *
 * Uses the REAL Express app, Better Auth cookies, Drizzle PostgreSQL repositories,
 * Streamable HTTP `/mcp` server, deterministic guardrails, and SSE streams against
 * the isolated Neon testing branch (`assertIsolatedTestDatabaseUrl`), paired with a
 * deterministic `MockLanguageModelV4` so browser tests consume zero Gemini quota.
 */
loadRootEnv();

const E2E_EMAIL_PREFIX = "e2e-pw-%";

function makeUsage() {
  return {
    inputTokens: { total: 42, noCache: 42, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 18, text: 18, reasoning: 0 },
  };
}

function extractTextFromPromptPart(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
        return part.text;
      }
      return "";
    })
    .join(" ");
}

function buildSearchArgsFromText(text: string): Record<string, unknown> {
  const args: Record<string, unknown> = { limit: 6 };
  if (text.includes("jain")) args.jainFriendly = true;
  if (text.includes("spicy") || text.includes("chatpata")) args.minSpice = 3;
  if (text.includes("30 minute")) args.maxEtaMinutes = 30;
  if (text.includes("south indian")) args.query = "dosa";
  else if (text.includes("biryani")) args.query = "biryani";
  else if (text.includes("paneer")) args.query = "paneer";
  else if (text.includes("pav bhaji")) args.query = "pav bhaji";

  const underMatch = text.match(/under\s*₹?\s*(\d+)/);
  const atMostMatch = text.match(/at most\s*₹?\s*(\d+)/);
  if (underMatch) {
    const cap = Number(underMatch[1]);
    args.maxPrice = cap - 1;
    args.maxTotal = cap;
    args.strictMaxTotal = true;
  } else if (atMostMatch) {
    const cap = Number(atMostMatch[1]);
    args.maxPrice = cap;
    args.maxTotal = cap;
    args.strictMaxTotal = false;
  }

  return args;
}

function buildMockModel() {
  return new MockLanguageModelV4({
    doStream: async (options) => {
      const prompt = options.prompt ?? [];
      let lastUserText = "";
      let lastToolName = "";
      let hasToolAfterLastUser = false;

      for (const msg of prompt) {
        if (msg.role === "user") {
          lastUserText = extractTextFromPromptPart(msg.content).toLowerCase();
          hasToolAfterLastUser = false;
          lastToolName = "";
        } else if (msg.role === "tool") {
          hasToolAfterLastUser = true;
          const parts = Array.isArray(msg.content) ? msg.content : [];
          for (const p of parts) {
            if (p && typeof p === "object" && "toolName" in p && typeof p.toolName === "string") {
              lastToolName = p.toolName;
            }
          }
        }
      }

      // Reproduce empty model output on descriptive healthy+spicy request (NO false "Done!")
      if (lastUserText.includes("spicy which is good for health") && !hasToolAfterLastUser) {
        return {
          stream: convertArrayToReadableStream([
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "STOP" },
              usage: makeUsage(),
            },
          ]),
        };
      }

      // Deterministic timeout-after-recommendations scenario (preserves active budget constraints!)
      // Uses "compare" keyword so it reaches step 2 (bypassing result-first single-step path).
      if (lastUserText.includes("timeout recovery")) {
        if (!hasToolAfterLastUser) {
          return {
            stream: convertArrayToReadableStream([
              {
                type: "tool-call",
                toolCallId: "e2e-timeout-search",
                toolName: "search_restaurants",
                input: JSON.stringify(buildSearchArgsFromText(lastUserText)),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
                usage: makeUsage(),
              },
            ]),
          };
        }
        throw new Error("Simulated Gemini step-2 timeout after 60000ms");
      }

      // Preview order flow
      if (lastUserText.includes("preview my order") || lastUserText.includes("review order")) {
        if (!hasToolAfterLastUser) {
          return {
            stream: convertArrayToReadableStream([
              {
                type: "tool-call",
                toolCallId: "e2e-preview",
                toolName: "preview_order",
                input: JSON.stringify({}),
              },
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
            { type: "text-start", id: "t-prev" },
            {
              type: "text-delta",
              id: "t-prev",
              delta: "I've prepared your order preview below. Confirm whenever you're ready.",
            },
            { type: "text-end", id: "t-prev" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "STOP" },
              usage: makeUsage(),
            },
          ]),
        };
      }

      // Default restaurant/dish search flow
      if (!hasToolAfterLastUser) {
        return {
          stream: convertArrayToReadableStream([
            {
              type: "tool-call",
              toolCallId: "e2e-search",
              toolName: "search_restaurants",
              input: JSON.stringify(buildSearchArgsFromText(lastUserText)),
            },
            {
              type: "finish",
              finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
              usage: makeUsage(),
            },
          ]),
        };
      }

      const reply =
        lastToolName === "search_restaurants"
          ? "Here are verified matches tailored to your diet and budget."
          : "All set — let me know what you'd like to do next.";

      return {
        stream: convertArrayToReadableStream([
          { type: "text-start", id: "t-search" },
          { type: "text-delta", id: "t-search", delta: reply },
          { type: "text-end", id: "t-search" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "STOP" },
            usage: makeUsage(),
          },
        ]),
      };
    },
  });
}

async function cleanupE2eUsers(dbHandle: ReturnType<typeof createDbClient>) {
  try {
    const testUsers = await dbHandle.db
      .select({ id: user.id })
      .from(user)
      .where(sql`${user.email} LIKE ${E2E_EMAIL_PREFIX}`);
    const userIds = testUsers.map((u) => u.id);
    if (userIds.length === 0) return;

    const convRows = await dbHandle.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(inArray(conversations.userId, userIds));
    const convIds = convRows.map((c) => c.id);
    if (convIds.length > 0) {
      await dbHandle.db
        .delete(conversationMessages)
        .where(inArray(conversationMessages.conversationId, convIds));
      await dbHandle.db.delete(conversations).where(inArray(conversations.id, convIds));
    }

    const orderRows = await dbHandle.db
      .select({ id: orders.id })
      .from(orders)
      .where(inArray(orders.userId, userIds));
    const orderIds = orderRows.map((o) => o.id);
    if (orderIds.length > 0) {
      await dbHandle.db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
      await dbHandle.db.delete(orders).where(inArray(orders.id, orderIds));
    }
    await dbHandle.db.delete(orderConfirmations).where(inArray(orderConfirmations.userId, userIds));
    await dbHandle.db.delete(carts).where(inArray(carts.userId, userIds));
    await dbHandle.db.delete(user).where(inArray(user.id, userIds));
  } catch (err) {
    console.error("E2E cleanup warning:", err instanceof Error ? err.message : String(err));
  }
}

async function main() {
  const port = Number(process.env.E2E_API_PORT ?? "4100");
  const webOrigin = process.env.E2E_WEB_ORIGIN ?? "http://localhost:3100";

  const isolatedTestDbUrl = assertIsolatedTestDatabaseUrl({
    TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
    DATABASE_URL: process.env.DATABASE_URL,
    DIRECT_URL: process.env.DIRECT_URL,
  });

  const env = parseRuntimeEnv({
    ...process.env,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PORT: String(port),
    DATABASE_URL: isolatedTestDbUrl,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? crypto.randomBytes(32).toString("hex"),
    BETTER_AUTH_URL: `http://localhost:${port}`,
    WEB_ORIGIN: webOrigin,
  });

  const dbHandle = createDbClient(env.DATABASE_URL, { max: 8 });
  await cleanupE2eUsers(dbHandle);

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
  const mockModel = buildMockModel();
  const agentOrchestrator = createAgentOrchestrator({
    getModel: () => mockModel,
    modelId: "mock-e2e-model",
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    internalMcpAuth,
    profileService,
    conversationRepo,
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
    agentOrchestrator,
    mcpAllowedOrigins: [webOrigin],
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
  console.log(`[e2e-api] listening on http://127.0.0.1:${port} (origin ${webOrigin})`);

  const shutdown = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cleanupE2eUsers(dbHandle);
    await dbHandle.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("[e2e-api] failed to start:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
