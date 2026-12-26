import { Router, type RequestHandler } from "express";
import { HttpError } from "../middleware/error-handler.js";
import { agentChatRequestSchema } from "./agent-schemas.js";
import { type AgentOrchestrator } from "./agent-orchestrator.js";

function formatValidationError(error: {
  issues: Array<{ path: (string | number)[]; message: string }>;
}): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
}

/**
 * Thin authenticated controller for `POST /api/agent/chat`.
 * Supports both Better Auth session cookies and evaluation bearer tokens via `requireAuth`.
 * Never accepts client-supplied system messages, assistant messages, tool outputs, or approval flags.
 */
export function createAgentRouter(params: {
  orchestrator: AgentOrchestrator;
  requireAuth: RequestHandler;
  rateLimiter: RequestHandler;
}): Router {
  const router = Router();
  const { orchestrator, requireAuth, rateLimiter } = params;

  router.post("/api/agent/chat", requireAuth, rateLimiter, (req, res, next) => {
    void (async () => {
      if (!req.auth) {
        throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      }

      const parsed = agentChatRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }

      const result = await orchestrator.chat({
        userId: req.auth.userId,
        message: parsed.data.message,
        conversationId: parsed.data.conversationId,
      });

      const httpStatus =
        result.status === "rate_limited"
          ? 429
          : result.status === "provider_unavailable"
            ? 502
            : 200;

      res.status(httpStatus).json(result);
    })().catch(next);
  });

  return router;
}
