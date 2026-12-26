import { z } from "zod";
import { orderStatusSchema } from "./schemas.js";

export const APPROVAL_STATES = [
  "IDLE",
  "AWAITING_CLARIFICATION",
  "AWAITING_ORDER_APPROVAL",
  "AWAITING_ADDITIONAL_APPROVAL",
  "ORDER_PLACED",
] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];
export const approvalStateSchema = z.enum(APPROVAL_STATES);

export const SSE_EVENT_TYPES = [
  "conversation_started",
  "message_started",
  "agent_status",
  "tool_started",
  "tool_completed",
  "tool_failed",
  "cart_updated",
  "recommendations",
  "approval_required",
  "text_delta",
  "order_created",
  "order_updated",
  "usage",
  "response_completed",
  "error",
] as const;
export type SseEventType = (typeof SSE_EVENT_TYPES)[number];

export const sseEventEnvelopeSchema = z.object({
  event: z.enum(SSE_EVENT_TYPES),
  conversationId: z.string().uuid(),
  turnId: z.string().uuid(),
  seq: z.number().int().min(1),
  timestamp: z.string().datetime(),
  payload: z.record(z.unknown()),
});
export type SseEventEnvelope = z.infer<typeof sseEventEnvelopeSchema>;

export const orderStreamEventSchema = z.object({
  event: z.enum(["order_status", "order_terminal"]),
  orderId: z.string().uuid(),
  seq: z.number().int().min(1),
  timestamp: z.string().datetime(),
  payload: z.object({
    orderId: z.string().uuid(),
    status: orderStatusSchema,
    restaurantName: z.string(),
    etaMinutes: z.number().int().nonnegative(),
    elapsedSeconds: z.number().int().nonnegative(),
    canCancel: z.boolean(),
    isTerminal: z.boolean(),
    updatedAt: z.string().datetime(),
    cancelledAt: z.string().datetime().nullable(),
    timeline: z.array(
      z.object({
        status: orderStatusSchema,
        reached: z.boolean(),
        expectedOffsetSeconds: z.number().int().nonnegative(),
      }),
    ),
    simulationNotice: z.string(),
  }),
});
export type OrderStreamEvent = z.infer<typeof orderStreamEventSchema>;

export const publicPendingApprovalSummarySchema = z.object({
  round: z.union([z.literal(1), z.literal(2)]),
  totalInr: z.number().int().nonnegative(),
  expiresAt: z.string().datetime(),
  cartVersion: z.number().int().min(1),
  requiresHighValueConfirmation: z.boolean(),
  requiresDefaultBudgetConfirmation: z.boolean(),
  reasons: z.array(z.string()),
  requiredNextAction: z.string(),
});
export type PublicPendingApprovalSummary = z.infer<typeof publicPendingApprovalSummarySchema>;

export const conversationSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  approvalState: approvalStateSchema,
  pendingApproval: publicPendingApprovalSummarySchema.nullable().optional(),
  lastOrderId: z.string().uuid().nullable(),
  turnNumber: z.number().int().nonnegative(),
  version: z.number().int().min(1),
  lastMessageAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ConversationSummaryDto = z.infer<typeof conversationSummarySchema>;

export const createConversationInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
  })
  .strict()
  .default({});
export type CreateConversationInput = z.infer<typeof createConversationInputSchema>;

export const conversationIdParamSchema = z.object({
  conversationId: z.string().uuid("conversationId must be a valid UUID."),
});

export const paginationQuerySchema = z
  .object({
    limit: z.preprocess((v) => {
      if (v === undefined || v === "") return undefined;
      const n = Number(v);
      return Number.isNaN(n) ? v : n;
    }, z.number().int().min(1).max(100).default(20)),
    offset: z.preprocess((v) => {
      if (v === undefined || v === "") return undefined;
      const n = Number(v);
      return Number.isNaN(n) ? v : n;
    }, z.number().int().min(0).max(10_000).default(0)),
  })
  .strict();

export const conversationMessageDtoSchema = z.object({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  seq: z.number().int().min(1),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  metadata: z.record(z.unknown()),
  createdAt: z.string().datetime(),
});
export type ConversationMessageDto = z.infer<typeof conversationMessageDtoSchema>;
