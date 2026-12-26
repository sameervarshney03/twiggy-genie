import { type SseEventEnvelope } from "@twiggy/shared";
import { Router, type RequestHandler } from "express";
import { HttpError } from "../middleware/error-handler.js";
import { type AgentOrchestrator } from "./agent-orchestrator.js";
import { agentChatRequestSchema } from "./agent-schemas.js";

function formatValidationError(error: {
  issues: Array<{ path: (string | number)[]; message: string }>;
}): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
}

function writeSseEvent(res: { write(chunk: string): boolean }, evt: SseEventEnvelope): void {
  res.write(`event: ${evt.event}\ndata: ${JSON.stringify(evt)}\n\n`);
}

const STREAM_HEARTBEAT_MS = 15_000;

/**
 * Authenticated agent routes:
 * - `POST /api/agent/chat` (JSON response)
 * - `POST /api/agent/chat/stream` (SSE streaming via real AI SDK `streamText()`)
 *
 * Client disconnect aborts generation, clears heartbeat timer, revokes internal
 * MCP credentials, and releases the DB turn lease cleanly.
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
        clientMessageId: parsed.data.clientMessageId,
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

  router.post("/api/agent/chat/stream", requireAuth, rateLimiter, (req, res, next) => {
    void (async () => {
      if (!req.auth) {
        throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      }

      const parsed = agentChatRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }

      const abortController = new AbortController();
      let clientDisconnected = false;

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();

      const heartbeat = setInterval(() => {
        if (!clientDisconnected && !res.writableEnded) {
          res.write(": heartbeat\n\n");
        }
      }, STREAM_HEARTBEAT_MS);
      heartbeat.unref();

      const onClose = () => {
        if (!res.writableEnded) {
          clientDisconnected = true;
          abortController.abort();
        }
        clearInterval(heartbeat);
      };
      res.on("close", onClose);

      try {
        await orchestrator.chat({
          userId: req.auth.userId,
          message: parsed.data.message,
          conversationId: parsed.data.conversationId,
          clientMessageId: parsed.data.clientMessageId,
          abortSignal: abortController.signal,
          onEvent: (evt) => {
            if (!clientDisconnected && !res.writableEnded) {
              writeSseEvent(res, evt);
            }
          },
        });
      } catch (err) {
        if (!clientDisconnected && !res.writableEnded) {
          const code = err instanceof HttpError ? err.code : "INTERNAL_ERROR";
          const message =
            err instanceof HttpError
              ? err.message
              : "An unexpected error occurred while streaming.";
          res.write(
            `event: error\ndata: ${JSON.stringify({
              event: "error",
              timestamp: new Date().toISOString(),
              payload: { code, message },
            })}\n\n`,
          );
        }
      } finally {
        clearInterval(heartbeat);
        res.off("close", onClose);
        if (!res.writableEnded) {
          res.end();
        }
      }
    })().catch(next);
  });

  return router;
}
