import http from "node:http";
import { createDbClient, loadRootEnv, sanitizeDbError } from "@twiggy/db";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { createAgentOrchestrator } from "./agent/agent-orchestrator.js";
import { createDrizzleConversationRepository } from "./agent/conversation-store.js";
import { createInternalMcpAuthService } from "./agent/internal-mcp-auth.js";
import { createGeminiLanguageModel } from "./agent/provider.js";
import { createApp } from "./app.js";
import { createBetterAuth } from "./auth/better-auth.js";
import {
  createDrizzleEvalTokenRepository,
  createEvalTokenService,
} from "./auth/eval-token-service.js";
import { createDrizzleProfileRepository, createProfileService } from "./auth/profile-service.js";
import { createCartService } from "./commerce/cart-service.js";
import { createDrizzleCatalogueRepository } from "./commerce/catalogue-repository.js";
import { createCatalogueService } from "./commerce/catalogue-service.js";
import { createCheckoutOrderService } from "./commerce/checkout-order-service.js";
import { parseRuntimeEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";

loadRootEnv();
const env = parseRuntimeEnv();
const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV === "test");

const dbHandle = createDbClient(env.DATABASE_URL);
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
  lifecycleTimings: {
    acceptedSeconds: env.ORDER_SIM_ACCEPTED_SECONDS,
    preparingSeconds: env.ORDER_SIM_PREPARING_SECONDS,
    outForDeliverySeconds: env.ORDER_SIM_OUT_FOR_DELIVERY_SECONDS,
    deliveredSeconds: env.ORDER_SIM_DELIVERED_SECONDS,
  },
});

const conversationRepo = createDrizzleConversationRepository(dbHandle.db);

const agentOrchestrator = createAgentOrchestrator({
  getModel: () =>
    createGeminiLanguageModel({
      apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
      modelId: env.GEMINI_MODEL,
    }),
  modelId: env.GEMINI_MODEL,
  thinkingLevel: env.GEMINI_THINKING_LEVEL,
  mcpUrl: env.MCP_SERVER_URL,
  internalMcpAuth,
  profileService,
  conversationRepo,
  logger,
  config: {
    maxSteps: env.AGENT_MAX_STEPS,
    maxToolCalls: env.AGENT_MAX_TOOL_CALLS,
    maxOutputTokens: env.AGENT_MAX_OUTPUT_TOKENS,
    timeoutMs: env.AGENT_TIMEOUT_MS,
  },
});

const app = createApp({
  env,
  authHandler: toNodeHandler(auth),
  getSession: async (req) => {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (!session) {
      return null;
    }
    return { userId: session.user.id };
  },
  evalTokenService,
  internalMcpAuth,
  profileService,
  catalogueService,
  cartService,
  checkoutOrderService,
  conversationRepo,
  agentOrchestrator,
});

const server = http.createServer(app);

let isShuttingDown = false;

function shutdown(signal: string): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  logger.info({ signal }, "Graceful shutdown initiated");

  const forceExitTimer = setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10_000);
  forceExitTimer.unref();

  server.close((err) => {
    void (async () => {
      try {
        await dbHandle.close();
      } catch (closeErr) {
        logger.error({ err: sanitizeDbError(closeErr) }, "Error closing database pool");
      } finally {
        clearTimeout(forceExitTimer);
        if (err) {
          logger.error({ err }, "Error while closing HTTP server");
          process.exit(1);
        }
        logger.info("HTTP server and database pool closed cleanly");
        process.exit(0);
      }
    })();
  });
}

server.listen(env.PORT, "0.0.0.0", () => {
  logger.info(
    {
      port: env.PORT,
      host: "0.0.0.0",
      env: env.NODE_ENV,
      webOrigin: env.WEB_ORIGIN,
      mcpUrl: env.MCP_SERVER_URL,
      trustProxyHops: env.TRUST_PROXY_HOPS,
      mcpEndpoint: "/mcp",
    },
    "twiggy-api listening",
  );
});

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
