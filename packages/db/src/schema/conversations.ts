import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.js";
import { orders } from "./commerce.js";

/**
 * Persistent multi-turn conversations (Phase 4B).
 *
 * Security invariants:
 * - Strictly scoped to `user_id` with cascade delete when a user is deleted.
 * - `pending_approval_json` is SERVER-ONLY protected state (never returned by
 *   public conversation/message APIs or tool traces).
 * - `last_order_id` uses `ON DELETE SET NULL` so archiving/deleting conversations
 *   never deletes completed commerce orders.
 * - `processing_lock_until` + `processing_token` implement durable per-conversation
 *   turn serialization without holding open PostgreSQL transactions during LLM calls.
 */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New conversation"),
    approvalState: text("approval_state").notNull().default("IDLE"),
    pendingApprovalJson: jsonb("pending_approval_json").$type<Record<string, unknown> | null>(),
    lastRecommendationsJson: jsonb("last_recommendations_json")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    activeContextJson: jsonb("active_context_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    lastOrderId: uuid("last_order_id").references(() => orders.id, { onDelete: "set null" }),
    turnNumber: integer("turn_number").notNull().default(0),
    version: integer("version").notNull().default(1),
    processingLockUntil: timestamp("processing_lock_until", { withTimezone: true }),
    processingToken: uuid("processing_token"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("conversations_user_last_msg_idx").on(table.userId, table.lastMessageAt),
    index("conversations_user_archived_idx").on(table.userId, table.archivedAt),
    check(
      "conversations_approval_state_check",
      sql`${table.approvalState} IN ('IDLE', 'AWAITING_CLARIFICATION', 'AWAITING_ORDER_APPROVAL', 'AWAITING_ADDITIONAL_APPROVAL', 'ORDER_PLACED')`,
    ),
    check("conversations_turn_number_check", sql`${table.turnNumber} >= 0`),
    check("conversations_version_check", sql`${table.version} >= 1`),
  ],
);

/**
 * Persisted conversation messages with deterministic `seq` ordering and optional
 * `client_message_id` idempotency key for network retry / double-click safety.
 *
 * `metadata_json` stores ONLY sanitized public metadata (recommendations, trace,
 * usage, status, public pendingApproval summary) — never secrets, tokens, cookies,
 * raw confirmation IDs, or hidden model reasoning.
 */
export const conversationMessages = pgTable(
  "conversation_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role").notNull(),
    content: text("content").notNull(),
    clientMessageId: text("client_message_id"),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("conversation_messages_conv_seq_unique").on(table.conversationId, table.seq),
    unique("conversation_messages_conv_client_msg_unique").on(
      table.conversationId,
      table.clientMessageId,
    ),
    index("conversation_messages_conv_seq_idx").on(table.conversationId, table.seq),
    check("conversation_messages_seq_positive_check", sql`${table.seq} >= 1`),
    check("conversation_messages_role_check", sql`${table.role} IN ('user', 'assistant')`),
  ],
);
