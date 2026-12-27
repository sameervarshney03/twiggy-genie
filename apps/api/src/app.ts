import { type HealthResponse } from "@twiggy/shared";
import cors from "cors";
import express, { type Express, type RequestHandler } from "express";
import helmet from "helmet";
import { type AgentOrchestrator } from "./agent/agent-orchestrator.js";
import { createAgentRouter } from "./agent/agent-router.js";
import { createConversationRouter } from "./agent/conversation-router.js";
import { type ConversationRepository } from "./agent/conversation-store.js";
import { type InternalMcpAuthService } from "./agent/internal-mcp-auth.js";
import { createRequireAuth, type SessionLookupFn } from "./auth/auth-middleware.js";
import { type EvalTokenService } from "./auth/eval-token-service.js";
import { type ProfileService } from "./auth/profile-service.js";
import { type AppEnv } from "./config/env.js";
import { type CartService } from "./commerce/cart-service.js";
import { type CatalogueService } from "./commerce/catalogue-service.js";
import { type CheckoutOrderService } from "./commerce/checkout-order-service.js";
import { createLogger } from "./config/logger.js";
import { createMcpRouter } from "./mcp/mcp-router.js";
import { createErrorHandler, HttpError, notFoundHandler } from "./middleware/error-handler.js";
import { createIpRateLimiter } from "./middleware/rate-limit.js";
import { createCommerceRouter } from "./routes/commerce.js";
import { createEvalTokenRouter } from "./routes/eval-token.js";
import { createOrderCartRouter } from "./routes/orders.js";
import { createProfileRouter } from "./routes/profile.js";

export interface CreateAppOptions {
  env: AppEnv;
  /**
   * Better Auth handler mounted at `/api/auth/*` BEFORE `express.json()` so
   * request body streams remain intact for Better Auth.
   */
  authHandler?: RequestHandler;
  getSession?: SessionLookupFn;
  evalTokenService?: EvalTokenService;
  internalMcpAuth?: InternalMcpAuthService;
  profileService?: ProfileService;
  catalogueService?: CatalogueService;
  cartService?: CartService;
  checkoutOrderService?: CheckoutOrderService;
  agentOrchestrator?: AgentOrchestrator;
  conversationRepo?: ConversationRepository;
  mcpAllowedOrigins?: readonly string[];
}

/**
 * Builds the Express application without starting an HTTP listener so
 * unit and integration tests can import and invoke routes directly.
 */
export function createApp(options: CreateAppOptions): Express {
  const {
    env,
    authHandler,
    getSession,
    evalTokenService,
    internalMcpAuth,
    profileService,
    catalogueService,
    cartService,
    checkoutOrderService,
    agentOrchestrator,
    conversationRepo,
    mcpAllowedOrigins,
  } = options;
  const isTest = env.NODE_ENV === "test";
  const isProduction = env.NODE_ENV === "production";
  const logger = createLogger(env.LOG_LEVEL, isTest);

  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY_HOPS > 0 ? env.TRUST_PROXY_HOPS : false);

  app.use(helmet());

  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow non-browser / server-to-server requests (no Origin header) and the explicit WEB_ORIGIN.
        if (!origin || origin === env.WEB_ORIGIN) {
          callback(null, true);
          return;
        }
        callback(new HttpError(403, "FORBIDDEN_ORIGIN", "Origin is not allowed by CORS policy."));
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Last-Event-ID",
      ],
      exposedHeaders: ["Mcp-Session-Id", "MCP-Protocol-Version", "WWW-Authenticate"],
    }),
  );

  // Safe metadata-only request logging (never logs headers, bodies, tokens, or responses).
  app.use((req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      logger.info(
        {
          method: req.method,
          path: req.path,
          statusCode: res.statusCode,
          durationMs: Date.now() - start,
        },
        "HTTP request completed",
      );
    });
    next();
  });

  // IMPORTANT: Mount Better Auth BEFORE express.json() so it receives the raw stream.
  if (authHandler) {
    app.all("/api/auth/*", (req, res, next) => {
      const origin = req.headers.origin;
      if (origin && origin !== env.WEB_ORIGIN) {
        next(new HttpError(403, "FORBIDDEN_ORIGIN", "Untrusted request origin."));
        return;
      }
      authHandler(req, res, next);
    });
  }

  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    const payload: HealthResponse = {
      status: "ok",
      service: "twiggy-api",
      timestamp: new Date().toISOString(),
    };
    res.status(200).json(payload);
  });

  if (evalTokenService) {
    const evalRateLimiter = createIpRateLimiter({
      windowMs: 60_000,
      maxRequests: env.EVAL_TOKEN_RATE_LIMIT_PER_MIN,
    });
    app.use(createEvalTokenRouter({ evalTokenService, rateLimiter: evalRateLimiter }));
  }

  if (profileService && evalTokenService && getSession) {
    const requireAuth = createRequireAuth({
      getSession,
      verifyBearerToken: (rawToken) => evalTokenService.verifyBearerToken(rawToken),
    });
    app.use(createProfileRouter({ profileService, requireAuth }));
    if (catalogueService) {
      app.use(createCommerceRouter({ catalogueService, requireAuth }));
    }
    if (cartService && checkoutOrderService) {
      app.use(createOrderCartRouter({ cartService, checkoutOrderService, requireAuth }));
    }
    if (conversationRepo) {
      app.use(createConversationRouter({ conversationRepo, requireAuth }));
    }
    if (agentOrchestrator) {
      const agentRateLimiter = createIpRateLimiter({
        windowMs: 60_000,
        maxRequests: env.AGENT_RATE_LIMIT_PER_MIN,
      });
      app.use(
        createAgentRouter({
          orchestrator: agentOrchestrator,
          requireAuth,
          rateLimiter: agentRateLimiter,
        }),
      );
    }
  }

  if (evalTokenService && catalogueService && cartService && checkoutOrderService) {
    app.use(
      createMcpRouter({
        allowedOrigins: mcpAllowedOrigins ?? [env.WEB_ORIGIN],
        evalTokenService,
        internalMcpAuth,
        catalogueService,
        cartService,
        checkoutOrderService,
        logger,
      }),
    );
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger, isProduction));

  return app;
}
