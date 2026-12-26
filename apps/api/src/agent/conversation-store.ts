import crypto from "node:crypto";
import {
  and,
  asc,
  conversationMessages,
  conversations,
  desc,
  eq,
  isNull,
  sql,
  type TwiggyDb,
} from "@twiggy/db";
import {
  type ApprovalState,
  type ConversationMessageDto,
  type ConversationSummaryDto,
} from "@twiggy/shared";
import { type ModelMessage } from "ai";
import { HttpError } from "../middleware/error-handler.js";
import { type AgentRecommendation, type StoredPendingApproval } from "./agent-schemas.js";

export interface ConversationState {
  id: string;
  userId: string;
  title: string;
  approvalState: ApprovalState;
  pendingApproval: StoredPendingApproval | null;
  lastRecommendations: AgentRecommendation[];
  activeContext: Record<string, unknown>;
  lastOrderId: string | null;
  turnNumber: number;
  version: number;
  recentMessages: ModelMessage[];
}

export interface TurnLease {
  conversationId: string;
  userId: string;
  lockToken: string;
}

export interface CommitTurnInput {
  userId: string;
  conversationId: string;
  lockToken?: string;
  userMessage: string;
  assistantMessage: string;
  clientMessageId?: string;
  assistantMetadata: Record<string, unknown>;
  nextApprovalState: ApprovalState;
  nextPendingApproval: StoredPendingApproval | null;
  nextRecommendations: AgentRecommendation[];
  nextLastOrderId?: string | null;
  nextActiveContext?: Record<string, unknown>;
  turnNumber: number;
}

export interface ConversationRepository {
  createConversation(userId: string, title?: string): Promise<ConversationSummaryDto>;
  listConversations(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{
    conversations: ConversationSummaryDto[];
    pagination: { total: number; limit: number; offset: number; hasMore: boolean };
  }>;
  getConversationSummary(userId: string, conversationId: string): Promise<ConversationSummaryDto>;
  getMessages(
    userId: string,
    conversationId: string,
    limit: number,
    offset: number,
  ): Promise<{
    messages: ConversationMessageDto[];
    pagination: { total: number; limit: number; offset: number; hasMore: boolean };
  }>;
  archiveConversation(userId: string, conversationId: string): Promise<{ archived: true }>;

  loadOrCreateForTurn(userId: string, conversationId?: string): Promise<ConversationState>;
  findDuplicateTurnResponse(
    userId: string,
    conversationId: string,
    clientMessageId: string,
  ): Promise<Record<string, unknown> | null>;
  acquireTurnLease(userId: string, conversationId: string, leaseMs?: number): Promise<TurnLease>;
  releaseTurnLease(lease: TurnLease): Promise<void>;
  commitTurn(input: CommitTurnInput): Promise<void>;
  clearPendingApproval(
    userId: string,
    conversationId: string,
    nextState?: ApprovalState,
  ): Promise<void>;
}

const MAX_MODEL_HISTORY_MESSAGES = 12;
const DEFAULT_LEASE_MS = 90_000;

function deriveTitle(firstUserMessage: string): string {
  const cleaned = firstUserMessage.trim().replace(/\s+/g, " ");
  return cleaned.length <= 60 ? cleaned : `${cleaned.slice(0, 57)}...`;
}

function toPublicPendingApprovalSummary(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as StoredPendingApproval;
  if (typeof p.expiresAt !== "string" || Date.parse(p.expiresAt) <= Date.now()) {
    return null;
  }
  return {
    round: p.round,
    totalInr: p.totalInr,
    expiresAt: p.expiresAt,
    cartVersion: p.cartVersion,
    requiresHighValueConfirmation: Boolean(p.requiresHighValueConfirmation),
    requiresDefaultBudgetConfirmation: Boolean(p.requiresDefaultBudgetConfirmation),
    reasons: Array.isArray(p.reasons) ? p.reasons.map(String) : [],
    requiredNextAction: String(p.requiredNextAction ?? "CONFIRM_AND_PLACE_ORDER"),
  };
}

function toSummaryDto(row: {
  id: string;
  title: string;
  approvalState: string;
  pendingApprovalJson?: Record<string, unknown> | null;
  lastOrderId: string | null;
  turnNumber: number;
  version: number;
  lastMessageAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): ConversationSummaryDto {
  const pendingApproval = toPublicPendingApprovalSummary(row.pendingApprovalJson);
  return {
    id: row.id,
    title: row.title,
    approvalState:
      !pendingApproval &&
      (row.approvalState === "AWAITING_ORDER_APPROVAL" ||
        row.approvalState === "AWAITING_ADDITIONAL_APPROVAL")
        ? "IDLE"
        : (row.approvalState as ApprovalState),
    pendingApproval,
    lastOrderId: row.lastOrderId,
    turnNumber: row.turnNumber,
    version: row.version,
    lastMessageAt: row.lastMessageAt ? row.lastMessageAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Strips any accidental sensitive keys before persisting message metadata.
 */
function sanitizeMetadataForStorage(meta: Record<string, unknown>): Record<string, unknown> {
  const blocked = new Set([
    "confirmation_id",
    "confirmationId",
    "token",
    "rawToken",
    "authorization",
    "cookie",
    "apiKey",
    "secret",
  ]);
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (blocked.has(k)) continue;
      out[k] = walk(v);
    }
    return out;
  };
  return walk(meta) as Record<string, unknown>;
}

/**
 * PostgreSQL-backed persistent conversation repository using Drizzle ORM (Phase 4B).
 * Zero open DB transactions are held during slow Gemini inference calls; per-turn
 * concurrency is guarded via atomic `processing_lock_until` + `processing_token` leases.
 */
export function createDrizzleConversationRepository(
  db: TwiggyDb,
  now: () => Date = () => new Date(),
): ConversationRepository {
  async function requireOwnedActiveRow(userId: string, conversationId: string) {
    const rows = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), isNull(conversations.archivedAt)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
    }
    if (row.userId !== userId) {
      throw new HttpError(403, "FORBIDDEN", "You do not have access to this conversation.");
    }
    return row;
  }

  return {
    async createConversation(userId: string, title?: string): Promise<ConversationSummaryDto> {
      const [row] = await db
        .insert(conversations)
        .values({
          userId,
          title: title?.trim() || "New conversation",
          approvalState: "IDLE",
        })
        .returning();
      return toSummaryDto(row!);
    },

    async listConversations(userId: string, limit: number, offset: number) {
      const countRes = await db.execute<{ count: string }>(
        sql`SELECT COUNT(*)::text AS count FROM conversations WHERE user_id = ${userId} AND archived_at IS NULL`,
      );
      const total = Number(countRes.rows[0]?.count ?? "0");
      const rows = await db
        .select()
        .from(conversations)
        .where(and(eq(conversations.userId, userId), isNull(conversations.archivedAt)))
        .orderBy(desc(conversations.lastMessageAt), desc(conversations.createdAt))
        .limit(limit)
        .offset(offset);

      return {
        conversations: rows.map(toSummaryDto),
        pagination: { total, limit, offset, hasMore: offset + rows.length < total },
      };
    },

    async getConversationSummary(
      userId: string,
      conversationId: string,
    ): Promise<ConversationSummaryDto> {
      const row = await requireOwnedActiveRow(userId, conversationId);
      return toSummaryDto(row);
    },

    async getMessages(userId: string, conversationId: string, limit: number, offset: number) {
      await requireOwnedActiveRow(userId, conversationId);
      const countRes = await db.execute<{ count: string }>(
        sql`SELECT COUNT(*)::text AS count FROM conversation_messages WHERE conversation_id = ${conversationId}`,
      );
      const total = Number(countRes.rows[0]?.count ?? "0");
      const rows = await db
        .select()
        .from(conversationMessages)
        .where(eq(conversationMessages.conversationId, conversationId))
        .orderBy(asc(conversationMessages.seq))
        .limit(limit)
        .offset(offset);

      return {
        messages: rows.map((m) => ({
          id: m.id,
          conversationId: m.conversationId,
          seq: m.seq,
          role: m.role as "user" | "assistant",
          content: m.content,
          metadata: sanitizeMetadataForStorage(m.metadataJson ?? {}),
          createdAt: m.createdAt.toISOString(),
        })),
        pagination: { total, limit, offset, hasMore: offset + rows.length < total },
      };
    },

    async archiveConversation(userId: string, conversationId: string): Promise<{ archived: true }> {
      await requireOwnedActiveRow(userId, conversationId);
      const current = now();
      await db
        .update(conversations)
        .set({
          archivedAt: current,
          pendingApprovalJson: null,
          processingLockUntil: null,
          processingToken: null,
          updatedAt: current,
        })
        .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
      // Note: completed orders are NEVER deleted (last_order_id is ON DELETE SET NULL).
      return { archived: true };
    },

    async loadOrCreateForTurn(userId: string, conversationId?: string): Promise<ConversationState> {
      let row;
      if (conversationId) {
        row = await requireOwnedActiveRow(userId, conversationId);
      } else {
        const [created] = await db
          .insert(conversations)
          .values({ userId, title: "New conversation", approvalState: "IDLE" })
          .returning();
        row = created!;
      }

      const recentRows = await db
        .select({ role: conversationMessages.role, content: conversationMessages.content })
        .from(conversationMessages)
        .where(eq(conversationMessages.conversationId, row.id))
        .orderBy(desc(conversationMessages.seq))
        .limit(MAX_MODEL_HISTORY_MESSAGES);

      recentRows.reverse();

      const rawApproval = row.pendingApprovalJson as StoredPendingApproval | null;
      const isExpired =
        rawApproval !== null && Date.parse(rawApproval.expiresAt) <= now().getTime();
      const pendingApproval = isExpired ? null : rawApproval;
      const approvalState: ApprovalState = isExpired
        ? "IDLE"
        : (row.approvalState as ApprovalState);

      return {
        id: row.id,
        userId: row.userId,
        title: row.title,
        approvalState,
        pendingApproval,
        lastRecommendations: Array.isArray(row.lastRecommendationsJson)
          ? (row.lastRecommendationsJson as unknown as AgentRecommendation[])
          : [],
        activeContext: (row.activeContextJson ?? {}) as Record<string, unknown>,
        lastOrderId: row.lastOrderId,
        turnNumber: row.turnNumber,
        version: row.version,
        recentMessages: recentRows.map((m) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        })),
      };
    },

    async findDuplicateTurnResponse(
      userId: string,
      conversationId: string,
      clientMessageId: string,
    ): Promise<Record<string, unknown> | null> {
      await requireOwnedActiveRow(userId, conversationId);
      const userRows = await db
        .select({ seq: conversationMessages.seq })
        .from(conversationMessages)
        .where(
          and(
            eq(conversationMessages.conversationId, conversationId),
            eq(conversationMessages.clientMessageId, clientMessageId),
          ),
        )
        .limit(1);

      const userMsg = userRows[0];
      if (!userMsg) return null;

      const assistantRows = await db
        .select({
          content: conversationMessages.content,
          metadataJson: conversationMessages.metadataJson,
        })
        .from(conversationMessages)
        .where(
          and(
            eq(conversationMessages.conversationId, conversationId),
            eq(conversationMessages.seq, userMsg.seq + 1),
            eq(conversationMessages.role, "assistant"),
          ),
        )
        .limit(1);

      const assistantMsg = assistantRows[0];
      if (!assistantMsg) {
        return { duplicateInProgress: true };
      }
      return {
        message: assistantMsg.content,
        ...(sanitizeMetadataForStorage(assistantMsg.metadataJson ?? {}) as Record<string, unknown>),
      };
    },

    async acquireTurnLease(
      userId: string,
      conversationId: string,
      leaseMs = DEFAULT_LEASE_MS,
    ): Promise<TurnLease> {
      const lockToken = crypto.randomUUID();
      const current = now();
      const lockUntil = new Date(current.getTime() + leaseMs);

      const updated = await db.execute<{ id: string }>(sql`
        UPDATE conversations
        SET processing_lock_until = ${lockUntil},
            processing_token = ${lockToken},
            updated_at = ${current}
        WHERE id = ${conversationId}
          AND user_id = ${userId}
          AND archived_at IS NULL
          AND (processing_lock_until IS NULL OR processing_lock_until < ${current})
        RETURNING id
      `);

      if (updated.rows.length === 0) {
        // Distinguish missing/foreign vs actively locked.
        await requireOwnedActiveRow(userId, conversationId);
        throw new HttpError(
          409,
          "CONVERSATION_BUSY",
          "Another message in this conversation is still being processed. Please wait a moment.",
        );
      }

      return { conversationId, userId, lockToken };
    },

    async releaseTurnLease(lease: TurnLease): Promise<void> {
      await db.execute(sql`
        UPDATE conversations
        SET processing_lock_until = NULL,
            processing_token = NULL,
            updated_at = ${now()}
        WHERE id = ${lease.conversationId}
          AND user_id = ${lease.userId}
          AND processing_token = ${lease.lockToken}
      `);
    },

    async commitTurn(input: CommitTurnInput): Promise<void> {
      const current = now();
      const cleanMeta = sanitizeMetadataForStorage(input.assistantMetadata);

      await db.transaction(async (tx) => {
        const lockRes = await tx.execute<{
          id: string;
          title: string;
          turn_number: number;
          version: number;
          last_order_id: string | null;
        }>(sql`
          SELECT id, title, turn_number, version, last_order_id
          FROM conversations
          WHERE id = ${input.conversationId} AND user_id = ${input.userId} AND archived_at IS NULL
          FOR UPDATE
        `);
        const conv = lockRes.rows[0];
        if (!conv) {
          throw new HttpError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
        }

        const seqRes = await tx.execute<{ max_seq: number }>(sql`
          SELECT COALESCE(MAX(seq), 0)::int AS max_seq
          FROM conversation_messages
          WHERE conversation_id = ${input.conversationId}
        `);
        const nextSeq = Number(seqRes.rows[0]?.max_seq ?? 0) + 1;

        await tx.insert(conversationMessages).values([
          {
            conversationId: input.conversationId,
            seq: nextSeq,
            role: "user",
            content: input.userMessage,
            clientMessageId: input.clientMessageId ?? null,
            metadataJson: {},
            createdAt: current,
          },
          {
            conversationId: input.conversationId,
            seq: nextSeq + 1,
            role: "assistant",
            content: input.assistantMessage,
            clientMessageId: null,
            metadataJson: cleanMeta,
            createdAt: current,
          },
        ]);

        const nextTitle =
          conv.title === "New conversation" && conv.turn_number === 0
            ? deriveTitle(input.userMessage)
            : conv.title;

        await tx
          .update(conversations)
          .set({
            title: nextTitle,
            approvalState: input.nextApprovalState,
            pendingApprovalJson: input.nextPendingApproval as unknown as Record<
              string,
              unknown
            > | null,
            lastRecommendationsJson: input.nextRecommendations as unknown as Array<
              Record<string, unknown>
            >,
            activeContextJson: input.nextActiveContext ?? {},
            lastOrderId:
              input.nextLastOrderId !== undefined ? input.nextLastOrderId : conv.last_order_id,
            turnNumber: input.turnNumber,
            version: conv.version + 1,
            lastMessageAt: current,
            updatedAt: current,
            processingLockUntil: null,
            processingToken: null,
          })
          .where(eq(conversations.id, input.conversationId));
      });
    },

    async clearPendingApproval(
      userId: string,
      conversationId: string,
      nextState: ApprovalState = "IDLE",
    ): Promise<void> {
      await db
        .update(conversations)
        .set({
          approvalState: nextState,
          pendingApprovalJson: null,
          updatedAt: now(),
        })
        .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
    },
  };
}

/**
 * In-memory implementation strictly for fast offline unit tests.
 * Shares the exact same `ConversationRepository` interface as Drizzle/PostgreSQL.
 */
export function createInMemoryConversationStore(
  nowMs: () => number = () => Date.now(),
): ConversationRepository {
  interface MemConv {
    summary: ConversationSummaryDto;
    userId: string;
    pendingApproval: StoredPendingApproval | null;
    lastRecommendations: AgentRecommendation[];
    activeContext: Record<string, unknown>;
    messages: ConversationMessageDto[];
    lockToken: string | null;
    lockUntilMs: number;
    archived: boolean;
  }

  const store = new Map<string, MemConv>();

  function requireOwned(userId: string, id: string): MemConv {
    const rec = store.get(id);
    if (!rec || rec.archived) {
      throw new HttpError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
    }
    if (rec.userId !== userId) {
      throw new HttpError(403, "FORBIDDEN", "You do not have access to this conversation.");
    }
    return rec;
  }

  return {
    async createConversation(userId, title) {
      const id = crypto.randomUUID();
      const iso = new Date(nowMs()).toISOString();
      const rec: MemConv = {
        userId,
        summary: {
          id,
          title: title?.trim() || "New conversation",
          approvalState: "IDLE",
          lastOrderId: null,
          turnNumber: 0,
          version: 1,
          lastMessageAt: null,
          createdAt: iso,
          updatedAt: iso,
        },
        pendingApproval: null,
        lastRecommendations: [],
        activeContext: {},
        messages: [],
        lockToken: null,
        lockUntilMs: 0,
        archived: false,
      };
      store.set(id, rec);
      return { ...rec.summary };
    },

    async listConversations(userId, limit, offset) {
      const all = [...store.values()]
        .filter((r) => r.userId === userId && !r.archived)
        .sort((a, b) =>
          (b.summary.lastMessageAt ?? "").localeCompare(a.summary.lastMessageAt ?? ""),
        );
      const slice = all.slice(offset, offset + limit).map((r) => ({ ...r.summary }));
      return {
        conversations: slice,
        pagination: {
          total: all.length,
          limit,
          offset,
          hasMore: offset + slice.length < all.length,
        },
      };
    },

    async getConversationSummary(userId, conversationId) {
      const rec = requireOwned(userId, conversationId);
      return {
        ...rec.summary,
        pendingApproval: toPublicPendingApprovalSummary(rec.pendingApproval),
      };
    },

    async getMessages(userId, conversationId, limit, offset) {
      const rec = requireOwned(userId, conversationId);
      const slice = rec.messages.slice(offset, offset + limit);
      return {
        messages: slice,
        pagination: {
          total: rec.messages.length,
          limit,
          offset,
          hasMore: offset + slice.length < rec.messages.length,
        },
      };
    },

    async archiveConversation(userId, conversationId) {
      const rec = requireOwned(userId, conversationId);
      rec.archived = true;
      rec.pendingApproval = null;
      return { archived: true };
    },

    async loadOrCreateForTurn(userId, conversationId) {
      let rec: MemConv;
      if (conversationId) {
        rec = requireOwned(userId, conversationId);
      } else {
        const created = await this.createConversation(userId);
        rec = store.get(created.id)!;
      }

      const expired =
        rec.pendingApproval !== null && Date.parse(rec.pendingApproval.expiresAt) <= nowMs();
      if (expired) {
        rec.pendingApproval = null;
        rec.summary.approvalState = "IDLE";
      }

      const recent = rec.messages.slice(-MAX_MODEL_HISTORY_MESSAGES).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      return {
        id: rec.summary.id,
        userId: rec.userId,
        title: rec.summary.title,
        approvalState: rec.summary.approvalState,
        pendingApproval: rec.pendingApproval,
        lastRecommendations: [...rec.lastRecommendations],
        activeContext: { ...rec.activeContext },
        lastOrderId: rec.summary.lastOrderId,
        turnNumber: rec.summary.turnNumber,
        version: rec.summary.version,
        recentMessages: recent,
      };
    },

    async findDuplicateTurnResponse(userId, conversationId, clientMessageId) {
      const rec = requireOwned(userId, conversationId);
      const idx = rec.messages.findIndex(
        (m) => m.role === "user" && m.metadata.__clientMessageId === clientMessageId,
      );
      if (idx === -1) return null;
      const assistant = rec.messages[idx + 1];
      if (!assistant) return { duplicateInProgress: true };
      return { message: assistant.content, ...sanitizeMetadataForStorage(assistant.metadata) };
    },

    async acquireTurnLease(userId, conversationId, leaseMs = DEFAULT_LEASE_MS) {
      const rec = requireOwned(userId, conversationId);
      if (rec.lockToken && rec.lockUntilMs > nowMs()) {
        throw new HttpError(409, "CONVERSATION_BUSY", "Conversation is busy.");
      }
      const lockToken = crypto.randomUUID();
      rec.lockToken = lockToken;
      rec.lockUntilMs = nowMs() + leaseMs;
      return { conversationId, userId, lockToken };
    },

    async releaseTurnLease(lease) {
      const rec = store.get(lease.conversationId);
      if (rec && rec.userId === lease.userId && rec.lockToken === lease.lockToken) {
        rec.lockToken = null;
        rec.lockUntilMs = 0;
      }
    },

    async commitTurn(input) {
      const rec = requireOwned(input.userId, input.conversationId);
      const iso = new Date(nowMs()).toISOString();
      const baseSeq = rec.messages.length + 1;
      rec.messages.push(
        {
          id: crypto.randomUUID(),
          conversationId: input.conversationId,
          seq: baseSeq,
          role: "user",
          content: input.userMessage,
          metadata: input.clientMessageId ? { __clientMessageId: input.clientMessageId } : {},
          createdAt: iso,
        },
        {
          id: crypto.randomUUID(),
          conversationId: input.conversationId,
          seq: baseSeq + 1,
          role: "assistant",
          content: input.assistantMessage,
          metadata: sanitizeMetadataForStorage(input.assistantMetadata),
          createdAt: iso,
        },
      );
      if (rec.summary.title === "New conversation" && rec.summary.turnNumber === 0) {
        rec.summary.title = deriveTitle(input.userMessage);
      }
      rec.summary.approvalState = input.nextApprovalState;
      rec.pendingApproval = input.nextPendingApproval;
      rec.lastRecommendations = [...input.nextRecommendations];
      if (input.nextActiveContext) rec.activeContext = { ...input.nextActiveContext };
      if (input.nextLastOrderId !== undefined) rec.summary.lastOrderId = input.nextLastOrderId;
      rec.summary.turnNumber = input.turnNumber;
      rec.summary.version += 1;
      rec.summary.lastMessageAt = iso;
      rec.summary.updatedAt = iso;
      rec.lockToken = null;
      rec.lockUntilMs = 0;
    },

    async clearPendingApproval(userId, conversationId, nextState = "IDLE") {
      const rec = requireOwned(userId, conversationId);
      rec.pendingApproval = null;
      rec.summary.approvalState = nextState;
      rec.summary.updatedAt = new Date(nowMs()).toISOString();
    },
  };
}
