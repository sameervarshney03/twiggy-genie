import {
  conversationIdParamSchema,
  createConversationInputSchema,
  paginationQuerySchema,
} from "@twiggy/shared";
import { Router, type RequestHandler } from "express";
import { HttpError } from "../middleware/error-handler.js";
import { type ConversationRepository } from "./conversation-store.js";

function formatValidationError(error: {
  issues: Array<{ path: (string | number)[]; message: string }>;
}): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
    .join("; ");
}

/**
 * Authenticated REST API for persistent multi-turn conversations (Phase 4B).
 * Never exposes `pending_approval_json` / raw confirmation IDs, credentials, or
 * another user's conversations. Archiving never deletes completed orders.
 */
export function createConversationRouter(params: {
  conversationRepo: ConversationRepository;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  const { conversationRepo, requireAuth } = params;

  router.post("/api/conversations", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsed = createConversationInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }
      const created = await conversationRepo.createConversation(req.auth.userId, parsed.data.title);
      res.status(201).json(created);
    })().catch(next);
  });

  router.get("/api/conversations", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsed = paginationQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }
      const list = await conversationRepo.listConversations(
        req.auth.userId,
        parsed.data.limit,
        parsed.data.offset,
      );
      res.status(200).json(list);
    })().catch(next);
  });

  router.get("/api/conversations/:conversationId", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = conversationIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const summary = await conversationRepo.getConversationSummary(
        req.auth.userId,
        parsedParam.data.conversationId,
      );
      res.status(200).json(summary);
    })().catch(next);
  });

  router.get("/api/conversations/:conversationId/messages", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = conversationIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const parsedQuery = paginationQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedQuery.error));
      }
      const msgs = await conversationRepo.getMessages(
        req.auth.userId,
        parsedParam.data.conversationId,
        parsedQuery.data.limit,
        parsedQuery.data.offset,
      );
      res.status(200).json(msgs);
    })().catch(next);
  });

  router.delete("/api/conversations/:conversationId", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = conversationIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const result = await conversationRepo.archiveConversation(
        req.auth.userId,
        parsedParam.data.conversationId,
      );
      res.status(200).json(result);
    })().catch(next);
  });

  return router;
}
