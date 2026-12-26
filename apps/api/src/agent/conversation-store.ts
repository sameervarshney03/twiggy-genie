import crypto from "node:crypto";
import { type ModelMessage } from "ai";
import { HttpError } from "../middleware/error-handler.js";
import { type StoredPendingApproval } from "./agent-schemas.js";

export interface ConversationRecord {
  id: string;
  userId: string;
  turnNumber: number;
  messages: ModelMessage[];
  pendingApproval: StoredPendingApproval | null;
  updatedAtMs: number;
}

export interface ConversationStore {
  getOrCreate(userId: string, conversationId?: string): ConversationRecord;
  appendTurn(
    userId: string,
    conversationId: string,
    userMessage: string,
    assistantMessage: string,
  ): void;
  setPendingApproval(
    userId: string,
    conversationId: string,
    approval: StoredPendingApproval | null,
  ): void;
  clearForUser(userId: string): void;
}

const MAX_HISTORY_MESSAGES = 12;
const MAX_CONVERSATIONS = 2000;
const CONVERSATION_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * Bounded per-user in-memory conversation and pending-approval store for Phase 4A.
 * Enforces strict ownership checks so users can never read or hijack another user's
 * conversation or confirmation state.
 */
export function createInMemoryConversationStore(
  nowMs: () => number = () => Date.now(),
): ConversationStore {
  const store = new Map<string, ConversationRecord>();

  function sweepExpired(currentMs: number): void {
    for (const [id, record] of store.entries()) {
      if (currentMs - record.updatedAtMs > CONVERSATION_TTL_MS) {
        store.delete(id);
      }
    }
  }

  function requireOwned(userId: string, conversationId: string): ConversationRecord {
    const record = store.get(conversationId);
    if (!record) {
      throw new HttpError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
    }
    if (record.userId !== userId) {
      throw new HttpError(403, "FORBIDDEN", "You do not have access to this conversation.");
    }
    return record;
  }

  return {
    getOrCreate(userId: string, conversationId?: string): ConversationRecord {
      const currentMs = nowMs();
      sweepExpired(currentMs);

      if (conversationId) {
        const record = requireOwned(userId, conversationId);
        // Drop expired pending approval automatically.
        if (record.pendingApproval && Date.parse(record.pendingApproval.expiresAt) <= currentMs) {
          record.pendingApproval = null;
        }
        record.updatedAtMs = currentMs;
        return record;
      }

      if (store.size >= MAX_CONVERSATIONS) {
        const oldestKey = store.keys().next().value;
        if (oldestKey) store.delete(oldestKey);
      }

      const id = crypto.randomUUID();
      const record: ConversationRecord = {
        id,
        userId,
        turnNumber: 0,
        messages: [],
        pendingApproval: null,
        updatedAtMs: currentMs,
      };
      store.set(id, record);
      return record;
    },

    appendTurn(
      userId: string,
      conversationId: string,
      userMessage: string,
      assistantMessage: string,
    ): void {
      const record = requireOwned(userId, conversationId);
      record.messages.push(
        { role: "user", content: userMessage },
        { role: "assistant", content: assistantMessage },
      );
      if (record.messages.length > MAX_HISTORY_MESSAGES) {
        record.messages = record.messages.slice(-MAX_HISTORY_MESSAGES);
      }
      record.updatedAtMs = nowMs();
    },

    setPendingApproval(
      userId: string,
      conversationId: string,
      approval: StoredPendingApproval | null,
    ): void {
      const record = requireOwned(userId, conversationId);
      record.pendingApproval = approval;
      record.updatedAtMs = nowMs();
    },

    clearForUser(userId: string): void {
      for (const [id, record] of store.entries()) {
        if (record.userId === userId) {
          store.delete(id);
        }
      }
    },
  };
}
