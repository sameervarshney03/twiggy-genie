import { z } from "zod";

export const AGENT_TRACE_EVENT_TYPES = [
  "tool_started",
  "tool_completed",
  "tool_failed",
  "cart_updated",
  "approval_required",
  "order_created",
  "response_completed",
] as const;
export type AgentTraceEventType = (typeof AGENT_TRACE_EVENT_TYPES)[number];

export const agentChatRequestSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1, "Message cannot be empty.")
      .max(1000, "Message must be at most 1000 characters."),
    conversationId: z.string().uuid("conversationId must be a valid UUID.").optional(),
    clientMessageId: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type AgentChatRequest = z.infer<typeof agentChatRequestSchema>;

export const agentToolTraceItemSchema = z.object({
  event: z.enum(AGENT_TRACE_EVENT_TYPES),
  tool: z.string().optional(),
  status: z.enum(["started", "completed", "failed", "info"]).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  summary: z.string(),
  timestamp: z.string().datetime(),
});
export type AgentToolTraceItem = z.infer<typeof agentToolTraceItemSchema>;

export const agentResponseSourceSchema = z.enum([
  "llm",
  "grounded_search",
  "deterministic_fast_path",
  "timeout_fallback",
  "recovery_fallback",
  "empty_model_recovery",
]);
export type AgentResponseSource = z.infer<typeof agentResponseSourceSchema>;

export const agentRoutingDecisionSchema = z.enum([
  "deterministic_fast_path",
  "high_confidence_search",
  "continuation_fast_path",
  "llm",
  "timeout_recovery",
  "empty_output_recovery",
]);
export type AgentRoutingDecision = z.infer<typeof agentRoutingDecisionSchema>;

export const agentUsageSchema = z.object({
  modelId: z.string(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  reasoningTokens: z.number().int().nonnegative().nullable(),
  totalTokens: z.number().int().nonnegative().nullable(),
  toolCallCount: z.number().int().nonnegative(),
  modelStepCount: z.number().int().nonnegative(),
  fallbackUsed: z.boolean().optional(),
  responseSource: agentResponseSourceSchema.optional(),
  routingDecision: agentRoutingDecisionSchema.optional(),
  costStatus: z.enum(["unavailable"]),
  costNote: z.string(),
});
export type AgentUsage = z.infer<typeof agentUsageSchema>;

export const pendingApprovalSummarySchema = z.object({
  round: z.union([z.literal(1), z.literal(2)]),
  totalInr: z.number().int().nonnegative(),
  expiresAt: z.string().datetime(),
  cartVersion: z.number().int().min(1),
  requiresHighValueConfirmation: z.boolean(),
  requiresDefaultBudgetConfirmation: z.boolean(),
  reasons: z.array(z.string()),
  requiredNextAction: z.string(),
});
export type PendingApprovalSummary = z.infer<typeof pendingApprovalSummarySchema>;

export const agentRecommendationSchema = z.object({
  restaurantId: z.string(),
  restaurantName: z.string(),
  dishId: z.string().optional(),
  dishName: z.string().optional(),
  priceInr: z.number().int().nonnegative().optional(),
  rating: z.number().min(1).max(5).optional(),
  etaMinutes: z.number().int().nonnegative().optional(),
  spiceLevel: z.number().int().min(0).max(5).optional(),
  vegType: z.string().optional(),
  jainFriendly: z.boolean().optional(),
  declaredAllergens: z.array(z.string()).optional(),
  withinDefaultBudget: z.boolean().optional(),
  cuisine: z.string().optional(),
  isOpen: z.boolean().optional(),
  appliedConstraints: z.record(z.unknown()).optional(),
});
export type AgentRecommendation = z.infer<typeof agentRecommendationSchema>;

export const agentChatResponseStatusSchema = z.enum([
  "completed",
  "no_matches",
  "cart_updated",
  "order_created",
  "approval_required",
  "clarification_needed",
  "empty_response",
  "recovered_after_model_error",
  "recovered_with_results",
  "rate_limited",
  "provider_unavailable",
]);
export type AgentChatResponseStatus = z.infer<typeof agentChatResponseStatusSchema>;

export const agentTimingsSchema = z.object({
  profileLoadMs: z.number().nonnegative(),
  conversationLoadMs: z.number().nonnegative(),
  internalCredMintMs: z.number().nonnegative(),
  mcpConnectMs: z.number().nonnegative(),
  mcpToolDiscoveryMs: z.number().nonnegative(),
  initialCartFetchMs: z.number().nonnegative(),
  modelStepDurationsMs: z.array(z.number().nonnegative()),
  toolCallDurationsMs: z.array(
    z.object({
      tool: z.string(),
      durationMs: z.number().nonnegative(),
      isError: z.boolean(),
    }),
  ),
  cleanupMs: z.number().nonnegative(),
  totalMs: z.number().nonnegative(),
  ttfeMs: z.number().nonnegative().optional(),
  ttftMs: z.number().nonnegative().nullable().optional(),
  providerPrepMs: z.number().nonnegative().optional(),
  systemPromptBytes: z.number().int().nonnegative().optional(),
  dynamicContextBytes: z.number().int().nonnegative().optional(),
  toolSchemaBytes: z.number().int().nonnegative().optional(),
  timeToFirstRecommendationMs: z.number().nonnegative().nullable().optional(),
});
export type AgentTimings = z.infer<typeof agentTimingsSchema>;

export const providerDiagnosticSchema = z.object({
  code: z.string(),
  category: z.string(),
  httpStatus: z.number().int().nullable(),
  sdkErrorClass: z.string().nullable(),
  retryAfterSeconds: z.number().int().positive().nullable(),
  abortSource: z.enum(["timeout", "client_abort", "none"]),
  failedStep: z.number().int().nonnegative().nullable(),
  elapsedMs: z.number().nonnegative(),
  finishReason: z.string().nullable(),
  sanitizedDetail: z.string().nullable(),
});
export type ProviderDiagnostic = z.infer<typeof providerDiagnosticSchema>;

export const streamDiagnosticsSchema = z.object({
  finishReason: z.string().nullable(),
  rawFinishReason: z.string().nullable(),
  modelStepCount: z.number().int().nonnegative(),
  modelGenerationCount: z.number().int().nonnegative(),
  toolCallCount: z.number().int().nonnegative(),
  toolNames: z.array(z.string()),
  toolValidationFailures: z.number().int().nonnegative(),
  toolExecutionFailures: z.number().int().nonnegative(),
  textDeltaCount: z.number().int().nonnegative(),
  accumulatedTextLength: z.number().int().nonnegative(),
  currentTurnRecommendationCount: z.number().int().nonnegative(),
  maxOutputTokens: z.number().int().nonnegative(),
  aborted: z.boolean(),
  timedOut: z.boolean(),
  unhandledStreamPartTypes: z.array(z.string()),
});
export type StreamDiagnostics = z.infer<typeof streamDiagnosticsSchema>;

export const agentChatResponseSchema = z.object({
  conversationId: z.string().uuid(),
  message: z.string(),
  status: agentChatResponseStatusSchema,
  recommendations: z.array(agentRecommendationSchema),
  trace: z.array(agentToolTraceItemSchema),
  cart: z.record(z.unknown()).nullable(),
  pendingApproval: pendingApprovalSummarySchema.nullable(),
  approvalState: z
    .enum([
      "IDLE",
      "AWAITING_CLARIFICATION",
      "AWAITING_ORDER_APPROVAL",
      "AWAITING_ADDITIONAL_APPROVAL",
      "ORDER_PLACED",
    ])
    .optional(),
  lastOrderId: z.string().uuid().nullable().optional(),
  usage: agentUsageSchema,
  latencyMs: z.number().int().nonnegative(),
  timings: agentTimingsSchema.optional(),
  errorDiagnostic: providerDiagnosticSchema.optional(),
  streamDiagnostics: streamDiagnosticsSchema.optional(),
});
export type AgentChatResponse = z.infer<typeof agentChatResponseSchema>;

export interface StoredPendingApproval {
  confirmationId: string;
  userId: string;
  conversationId: string;
  cartVersion: number;
  round: 1 | 2;
  totalInr: number;
  expiresAt: string;
  previewTurnNumber: number;
  requiresHighValueConfirmation: boolean;
  requiresDefaultBudgetConfirmation: boolean;
  reasons: string[];
  requiredNextAction: string;
}

export interface AgentConfig {
  maxSteps: number;
  maxToolCalls: number;
  maxOutputTokens: number;
  timeoutMs: number;
  maxToolResultBytes: number;
}

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  maxSteps: 5,
  maxToolCalls: 8,
  maxOutputTokens: 1024,
  timeoutMs: 60_000,
  maxToolResultBytes: 12_000,
};
