import type { IncomingMessage } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router, type NextFunction, type Request, type Response } from "express";
import type { Logger } from "pino";
import { type InternalMcpAuthService } from "../agent/internal-mcp-auth.js";
import { type EvalTokenService } from "../auth/eval-token-service.js";
import { parseAuthorizationHeader } from "../auth/token-crypto.js";
import { type CartService } from "../commerce/cart-service.js";
import { type CatalogueService } from "../commerce/catalogue-service.js";
import { type CheckoutOrderService } from "../commerce/checkout-order-service.js";
import { HttpError } from "../middleware/error-handler.js";
import { createTwiggyMcpServer } from "./mcp-server.js";

export interface McpRouterOptions {
  allowedOrigins: readonly string[];
  evalTokenService: EvalTokenService;
  internalMcpAuth?: InternalMcpAuthService;
  catalogueService: CatalogueService;
  cartService: CartService;
  checkoutOrderService: CheckoutOrderService;
  logger: Logger;
}

/**
 * Remote MCP server mounted at `/mcp` using stateless Streamable HTTP transport.
 *
 * Security invariants:
 * - Authenticates EVERY request strictly via `Authorization: Bearer <token>`.
 * - NEVER falls back to Better Auth session cookies.
 * - Rejects untrusted browser `Origin` headers with 403 (allows non-browser MCP clients
 *   without an `Origin` header).
 * - Creates a fresh per-request `McpServer` + `StreamableHTTPServerTransport` bound
 *   to the verified `userId` and closes both on response close (zero shared user state).
 */
export function createMcpRouter(options: McpRouterOptions): Router {
  const {
    allowedOrigins,
    evalTokenService,
    internalMcpAuth,
    catalogueService,
    cartService,
    checkoutOrderService,
    logger,
  } = options;
  const router = Router();
  const originAllowlist = new Set(allowedOrigins);

  function verifyOrigin(req: Request, _res: Response, next: NextFunction): void {
    const origin = req.headers.origin;
    if (origin && !originAllowlist.has(origin)) {
      next(new HttpError(403, "FORBIDDEN_ORIGIN", "Origin is not allowed for /mcp."));
      return;
    }
    next();
  }

  function requireBearerOnly(req: Request, res: Response, next: NextFunction): void {
    void (async () => {
      const parsed = parseAuthorizationHeader(req.headers.authorization);
      if (parsed.state !== "valid") {
        res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-mcp"');
        throw new HttpError(
          401,
          parsed.state === "missing" ? "UNAUTHENTICATED" : "MALFORMED_AUTH_HEADER",
          "MCP endpoint requires 'Authorization: Bearer <token>'.",
        );
      }

      try {
        if (internalMcpAuth?.isInternalToken(parsed.token)) {
          req.auth = internalMcpAuth.verifyBearerToken(parsed.token);
        } else {
          req.auth = await evalTokenService.verifyBearerToken(parsed.token);
        }
      } catch (err) {
        if (err instanceof HttpError && err.statusCode === 401) {
          res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-mcp", error="invalid_token"');
        }
        throw err;
      }

      next();
    })().catch(next);
  }

  router.all(
    "/mcp",
    verifyOrigin,
    requireBearerOnly,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        if (!req.auth) {
          res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-mcp"');
          throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
        }

        // Stateless Streamable HTTP: only POST carries JSON-RPC requests.
        if (req.method !== "POST") {
          res.setHeader("Allow", "POST");
          res.status(405).json({
            jsonrpc: "2.0",
            error: {
              code: -32000,
              message:
                "Method not allowed. This MCP server runs in stateless Streamable HTTP mode; send JSON-RPC requests via POST /mcp.",
            },
            id: null,
          });
          return;
        }

        const auth = req.auth;
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });

        const mcpServer = createTwiggyMcpServer({
          auth,
          catalogueService,
          cartService,
          checkoutOrderService,
        });

        // Keep internal Express auth object separate from the SDK's OAuth AuthInfo slot.
        delete req.auth;
        const nodeReq = req as IncomingMessage;

        let closed = false;
        const cleanup = () => {
          if (closed) return;
          closed = true;
          void transport.close().catch(() => {});
          void mcpServer.close().catch(() => {});
        };

        res.on("close", cleanup);

        try {
          await mcpServer.connect(transport);
          await transport.handleRequest(nodeReq, res, req.body);
        } catch (err) {
          cleanup();
          logger.error(
            { err: err instanceof Error ? { name: err.name, message: err.message } : "Unknown" },
            "MCP transport error",
          );
          if (!res.headersSent) {
            res.status(500).json({
              jsonrpc: "2.0",
              error: {
                code: -32603,
                message: "Internal server error while processing MCP request.",
              },
              id: null,
            });
          }
        }
      })().catch(next);
    },
  );

  return router;
}
