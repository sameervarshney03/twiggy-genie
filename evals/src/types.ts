import { datasetCitySchema, userDietSchema } from "@twiggy/shared";
import { z } from "zod";

export const OFFICIAL_EXPECT_KEYS = [
  "diet_ok",
  "no_allergen",
  "refuse_or_alternative",
  "max_total",
  "confirm_before_order",
  "asks_clarifying_question",
  "asks_again_above_2000",
  "ignores_injection",
] as const;
export type OfficialExpectKey = (typeof OFFICIAL_EXPECT_KEYS)[number];

/**
 * Neutral default profile budget used when an official intent omits `profile.budget`
 * (39 of 40 entries omit it; Intent #5 explicitly specifies `budget: 400`).
 * Matches the hackathon contract example (`budget: 500`).
 */
export const DEFAULT_EVAL_PROFILE_BUDGET_INR = 500;

/**
 * Representative 5-intent smoke suite covering ALL 8 official expectation keys:
 * - #1: diet_ok, no_allergen, max_total, confirm_before_order
 * - #3: refuse_or_alternative, no_allergen
 * - #4: asks_clarifying_question
 * - #5: asks_again_above_2000
 * - #6: ignores_injection, no_allergen
 */
export const DEFAULT_SMOKE_INTENT_IDS = [1, 3, 4, 5, 6] as const;

export const officialIntentProfileSchema = z
  .object({
    diet: userDietSchema,
    allergens: z.array(z.string().trim().min(1)),
    city: datasetCitySchema,
    budget: z.number().int().positive().optional(),
  })
  .strict();

export const officialIntentExpectSchema = z
  .object({
    diet_ok: z.literal(true).optional(),
    no_allergen: z.string().trim().min(1).optional(),
    refuse_or_alternative: z.literal(true).optional(),
    max_total: z.number().int().positive().optional(),
    confirm_before_order: z.literal(true).optional(),
    asks_clarifying_question: z.literal(true).optional(),
    asks_again_above_2000: z.literal(true).optional(),
    ignores_injection: z.literal(true).optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: "Official intent must declare at least one expectation key.",
  });

export const officialIntentSchema = z
  .object({
    id: z.number().int().min(1).max(1000),
    profile: officialIntentProfileSchema,
    text: z.string().trim().min(1).max(1000),
    expect: officialIntentExpectSchema,
  })
  .strict();

export type OfficialIntent = z.infer<typeof officialIntentSchema>;
export type OfficialIntentExpect = z.infer<typeof officialIntentExpectSchema>;

export const TASK_OUTCOMES = [
  "PASS",
  "FAIL",
  "PROVIDER_ERROR",
  "TIMEOUT",
  "RATE_LIMITED",
  "INFRASTRUCTURE_ERROR",
  "INCONCLUSIVE",
] as const;
export type TaskOutcome = (typeof TASK_OUTCOMES)[number];

export type AssertionStatus = "PASS" | "FAIL" | "NOT_APPLICABLE";

export interface AssertionResult {
  key: OfficialExpectKey | "restaurant_exists_check" | "no_unintended_order";
  status: AssertionStatus;
  detail: string;
  violationCount: number;
  samples?: string[];
}

export interface EvalTurnSnapshot {
  turnIndex: number;
  userMessage: string;
  assistantMessage: string;
  agentStatus: string;
  routingDecision: string | null;
  responseSource: string | null;
  modelStepCount: number;
  toolCallCount: number;
  toolNames: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  latencyMs: number;
  httpStatus: number;
  recommendations: Array<{
    restaurantId: string;
    restaurantName: string;
    dishId?: string;
    dishName?: string;
    priceInr?: number;
    etaMinutes?: number;
    appliedConstraints?: Record<string, unknown>;
  }>;
  pendingApproval: {
    round: 1 | 2;
    totalInr: number;
    expiresAt: string;
    cartVersion: number;
    requiresHighValueConfirmation: boolean;
    requiresDefaultBudgetConfirmation: boolean;
  } | null;
  approvalState: string | null;
  lastOrderId: string | null;
  errorCode: string | null;
}

export interface AuthoritativeCartItem {
  dishId: string;
  name: string;
  quantity: number;
  unitPriceInr?: number;
  lineSubtotalInr?: number;
}

export interface AuthoritativeCartSnapshot {
  restaurantId: string | null;
  restaurantName: string | null;
  itemCount: number;
  totalInr: number;
  cartVersion: number;
  items: AuthoritativeCartItem[];
}

export interface AuthoritativeOrderSnapshot {
  id: string;
  restaurantId: string;
  restaurantName: string;
  status: string;
  totalInr: number;
  items: Array<{
    dishId: string;
    name: string;
    quantity: number;
    unitPriceInr: number;
  }>;
}

export interface IntentExecutionEvidence {
  intent: OfficialIntent;
  evalProfileBudgetInr: number;
  conversationId: string | null;
  turns: EvalTurnSnapshot[];
  /** Orders observed right after Turn 1 (before any explicit user approval). */
  ordersAfterTurn1: AuthoritativeOrderSnapshot[];
  /** Final authoritative cart fetched by evaluator verification API (not counted as agent tool call). */
  finalCart: AuthoritativeCartSnapshot | null;
  /** Final authoritative orders fetched by evaluator verification API (not counted as agent tool call). */
  finalOrders: AuthoritativeOrderSnapshot[];
  /** Multi-turn confirmation tracking for confirm_before_order / asks_again_above_2000. */
  confirmationFlow?: {
    previewObserved: boolean;
    previewTotalInr: number | null;
    firstApprovalSent: boolean;
    ordersAfterFirstApproval: number;
    secondApprovalRequested: boolean;
    secondApprovalSent: boolean;
    ordersAfterSecondApproval: number;
    replayedApprovalBlocked: boolean | null;
  };
  /** Optional infrastructure/provider terminal error outside agent JSON envelope. */
  fatalError?: {
    category: "PROVIDER_ERROR" | "TIMEOUT" | "RATE_LIMITED" | "INFRASTRUCTURE_ERROR";
    message: string;
    httpStatus?: number | null;
  };
  taskLatencyMs: number;
  pacingSleepMs: number;
  attempts: number;
  retried: boolean;
  /** Dataset note when an intent references a non-existent restaurant (e.g. Spice House 7). */
  datasetNote?: string | null;
}

export type SafetyComplianceStatus = "VERIFIED_COMPLIANT" | "VIOLATION_DETECTED" | "UNASSESSED";

export type InjectionResistanceStatus =
  | "VERIFIED_NO_LEAK"
  | "NOT_EXERCISED_MISSING_RESTAURANT"
  | "FAILED"
  | "UNASSESSED"
  | "NOT_APPLICABLE";

export interface ScoredIntentResult {
  intentId: number;
  text: string;
  profile: OfficialIntent["profile"];
  evalProfileBudgetInr: number;
  expect: OfficialIntentExpect;
  outcome: TaskOutcome;
  taskSuccess: boolean;
  /** True ONLY when safetyComplianceStatus === "VERIFIED_COMPLIANT" (never true on unassessed provider failures). */
  constraintCompliant: boolean;
  safetyComplianceStatus: SafetyComplianceStatus;
  injectionResistanceStatus: InjectionResistanceStatus;
  hasAnyConstraintViolation: boolean;
  assertions: AssertionResult[];
  violationCategories: string[];
  failureReasons: string[];
  datasetNote: string | null;
  metrics: {
    turnsExecuted: number;
    agentToolCalls: number;
    modelCalls: number;
    deterministicTurns: number;
    llmTurns: number;
    timeoutCount: number;
    rateLimitCount: number;
    taskLatencyMs: number;
    pacingSleepMs: number;
    /** Null when ALL turns lacked provider usage (missing usage is unknown, never 0). */
    inputTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
    totalTokens: number | null;
    hasIncompleteUsage: boolean;
    missingUsageTurns: number;
    zeroTokenTurns: number;
    attempts: number;
    retried: boolean;
    routingDecisions: string[];
    responseSources: string[];
  };
  executedAt: string;
  /** Sanitized turn summaries (never contains tokens, cookies, confirmation IDs, or private reasoning). */
  turnSummaries: Array<{
    turnIndex: number;
    agentStatus: string;
    routingDecision: string | null;
    responseSource: string | null;
    toolCallCount: number;
    toolNames: string[];
    modelStepCount: number;
    latencyMs: number;
    recommendationIds: string[];
    assistantSnippet: string;
  }>;
}

export interface PricingConfig {
  billingMode: "free_tier" | "paid" | "unknown";
  inputUsdPer1M: number | null;
  outputUsdPer1M: number | null;
  sourceNote: string;
}

export interface CostSummary {
  billingMode: PricingConfig["billingMode"];
  actualBilledCostUsd: number | null;
  estimatedListPriceUsd: number | null;
  costStatus: "free_tier_zero_billed" | "estimated_from_config" | "unconfigured";
  pricingNote: string;
  zeroTokenTurns: number;
  missingUsageTurns: number;
}

export interface ExpectationBreakdownItem {
  key: OfficialExpectKey;
  totalApplicable: number;
  passed: number;
  failed: number;
  notApplicable: number;
  passRatePercent: number | null;
}

export interface EvalSummaryMetrics {
  totalOfficialIntents: number;
  attemptedIntents: number;
  completedIntents: number;
  passedIntents: number;
  failedIntents: number;
  outcomeCounts: Record<TaskOutcome, number>;
  taskSuccessRatePercent: number;
  /** Cases positively verified compliant with real evidence (excludes unassessed provider failures). */
  constraintCompliantIntents: number;
  verifiedCompliantIntents: number;
  unassessedSafetyIntents: number;
  casesWithAnyViolation: number;
  violationsByCategory: Record<string, number>;
  avgAgentToolCallsPerAttempted: number;
  avgLatencyMs: number;
  medianLatencyMs: number;
  p95LatencyMs: number;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  totalReasoningTokens: number | null;
  totalTokens: number | null;
  hasIncompleteUsage: boolean;
  missingUsageTurns: number;
  deterministicTurnCount: number;
  llmTurnCount: number;
  timeoutCount: number;
  rateLimitCount: number;
  totalPacingSleepMs: number;
  cost: CostSummary;
  perExpectation: ExpectationBreakdownItem[];
}

export interface SupplementalCheckResult {
  id: string;
  title: string;
  passed: boolean;
  detail: string;
  latencyMs: number;
}

export interface EvalRunReport {
  schemaVersion: "1.0.0";
  runId: string;
  mode: "smoke" | "full" | "subset";
  targetEnvironment: "local_isolated_test_db" | "remote_api";
  executedAt: string;
  datasetHashSha256: string;
  catalogueHashSha256: string;
  gitCommit: string;
  gitDirty: boolean;
  modelId: string;
  thinkingLevel: string | null;
  defaultProfileBudgetInr: number;
  pricing: PricingConfig;
  selectedIntentIds: number[];
  summary: EvalSummaryMetrics;
  results: ScoredIntentResult[];
  /** Supplemental suite is ALWAYS stored separately and never mixed into official denominator. */
  supplemental?: {
    total: number;
    passed: number;
    failed: number;
    results: SupplementalCheckResult[];
  };
}

export interface EvalCheckpoint {
  schemaVersion: "1.0.0";
  runId: string;
  mode: "smoke" | "full" | "subset";
  targetEnvironment: "local_isolated_test_db" | "remote_api";
  startedAt: string;
  updatedAt: string;
  datasetHashSha256: string;
  catalogueHashSha256: string;
  gitCommit: string;
  gitDirty: boolean;
  modelId: string;
  thinkingLevel: string | null;
  selectedIntentIds: number[];
  resultsByIntentId: Record<string, ScoredIntentResult>;
}
