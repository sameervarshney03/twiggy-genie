import crypto from "node:crypto";
import { type ApprovalState, type McpToolName, type SseEventEnvelope } from "@twiggy/shared";
import { isStepCount, jsonSchema, streamText, tool, type LanguageModel, type ToolSet } from "ai";
import { type Logger } from "pino";
import { type ProfileService } from "../auth/profile-service.js";
import { HttpError } from "../middleware/error-handler.js";
import {
  DEFAULT_AGENT_CONFIG,
  type AgentChatResponse,
  type AgentConfig,
  type AgentRecommendation,
  type AgentRoutingDecision,
  type AgentToolTraceItem,
  type AgentTraceEventType,
  type PendingApprovalSummary,
  type StoredPendingApproval,
} from "./agent-schemas.js";
import {
  detectDeterministicFastPath,
  hasAutoConfirmBypassAttempt,
  hasCancelOrderIntent,
  hasClearCartIntent,
  isExplicitApprovalMessage,
  isVagueRequest,
  parseQuantityPronounTarget,
} from "./approval-gate.js";
import { type ConversationRepository, type TurnLease } from "./conversation-store.js";
import { computeInternalTokenTtlMs, type InternalMcpAuthService } from "./internal-mcp-auth.js";
import {
  compactToolResultForModel,
  createSdkMcpClientSession,
  type McpClientFactory,
} from "./mcp-client.js";
import { TWIGGY_GENIE_SYSTEM_PROMPT, buildDynamicContext } from "./prompts.js";
import {
  buildGeminiProviderOptions,
  classifyProviderError,
  createProviderQuotaGuard,
  normalizeAgentUsage,
  type GeminiThinkingLevel,
  type ProviderQuotaGuard,
} from "./provider.js";
import {
  assessHighConfidenceSearchIntent,
  detectRequestedSafetyConflict,
  diversifyRecommendations,
  extractDishQuantityRequest,
  extractNamedRestaurantRequest,
  extractPreferencesFromToolArgs,
  extractSearchPreferencesFromMessage,
  formatSearchPreferencesSummary,
  hasAnySearchPreference,
  isExplicitTopicReset,
  isGenericContinuationMessage,
  isShowMoreMessage,
  mergeSearchPreferences,
  readSeenDishIds,
  readStoredSearchPreferences,
  toSearchRestaurantsArgs,
  type ActiveSearchPreferences,
} from "./search-context.js";

export interface AgentOrchestratorDeps {
  getModel: () => LanguageModel;
  modelId: string;
  thinkingLevel?: GeminiThinkingLevel;
  mcpUrl: string;
  internalMcpAuth: InternalMcpAuthService;
  profileService: ProfileService;
  conversationRepo: ConversationRepository;
  mcpClientFactory?: McpClientFactory;
  quotaGuard?: ProviderQuotaGuard;
  logger?: Pick<Logger, "warn" | "error" | "info">;
  config?: Partial<AgentConfig>;
  now?: () => Date;
}

export interface ChatTurnParams {
  userId: string;
  message: string;
  conversationId?: string;
  clientMessageId?: string;
  abortSignal?: AbortSignal;
  onEvent?: (event: SseEventEnvelope) => void;
}

export interface AgentOrchestrator {
  chat(params: ChatTurnParams): Promise<AgentChatResponse>;
}

const MUTATING_TOOLS = new Set<McpToolName>([
  "add_to_cart",
  "preview_order",
  "place_order",
  "cancel_order",
]);

function toPublicPendingApproval(
  approval: StoredPendingApproval | null,
): PendingApprovalSummary | null {
  if (!approval) return null;
  return {
    round: approval.round,
    totalInr: approval.totalInr,
    expiresAt: approval.expiresAt,
    cartVersion: approval.cartVersion,
    requiresHighValueConfirmation: approval.requiresHighValueConfirmation,
    requiresDefaultBudgetConfirmation: approval.requiresDefaultBudgetConfirmation,
    reasons: [...approval.reasons],
    requiredNextAction: approval.requiredNextAction,
  };
}

function mapDishRecordToRecommendation(
  rest: Record<string, unknown>,
  dish: Record<string, unknown>,
): AgentRecommendation {
  return {
    restaurantId: String(rest.id ?? ""),
    restaurantName: String(rest.name ?? ""),
    dishId: String(dish.id ?? ""),
    dishName: String(dish.name ?? ""),
    priceInr: typeof dish.priceInr === "number" ? dish.priceInr : undefined,
    rating:
      typeof dish.rating === "number"
        ? dish.rating
        : typeof rest.rating === "number"
          ? rest.rating
          : undefined,
    etaMinutes:
      typeof (dish.eta as { etaMinutes?: number } | undefined)?.etaMinutes === "number"
        ? (dish.eta as { etaMinutes: number }).etaMinutes
        : undefined,
    spiceLevel: typeof dish.spiceLevel === "number" ? dish.spiceLevel : undefined,
    vegType: typeof dish.vegType === "string" ? dish.vegType : undefined,
    jainFriendly: typeof dish.jainFriendly === "boolean" ? dish.jainFriendly : undefined,
    declaredAllergens: Array.isArray(dish.declaredAllergens)
      ? dish.declaredAllergens.map(String)
      : undefined,
    withinDefaultBudget:
      typeof (dish.budget as { withinDefaultBudget?: boolean } | undefined)?.withinDefaultBudget ===
      "boolean"
        ? (dish.budget as { withinDefaultBudget: boolean }).withinDefaultBudget
        : undefined,
    cuisine: typeof rest.cuisine === "string" ? rest.cuisine : undefined,
    isOpen: typeof rest.isOpen === "boolean" ? rest.isOpen : undefined,
  };
}

function extractRecommendations(
  toolName: McpToolName,
  structured: Record<string, unknown> | null,
  options?: { diversify?: boolean; maxCount?: number; excludeDishIds?: ReadonlySet<string> },
): AgentRecommendation[] {
  if (!structured) return [];
  const raw: AgentRecommendation[] = [];

  if (toolName === "search_restaurants" && Array.isArray(structured.results)) {
    const restaurants = structured.results as Array<Record<string, unknown>>;
    // When few restaurants match, include ALL sampleMatchingDishes (not just dishes[0])
    // so diverse eligible dishes from the same restaurant are never silently discarded.
    const dishesPerRestaurant = restaurants.length <= 2 ? 10 : 2;
    for (const rest of restaurants.slice(0, 10)) {
      const dishes = Array.isArray(rest.sampleMatchingDishes)
        ? (rest.sampleMatchingDishes as Array<Record<string, unknown>>)
        : [];
      if (dishes.length === 0) {
        raw.push({
          restaurantId: String(rest.id ?? ""),
          restaurantName: String(rest.name ?? ""),
          rating: typeof rest.rating === "number" ? rest.rating : undefined,
          cuisine: typeof rest.cuisine === "string" ? rest.cuisine : undefined,
          isOpen: typeof rest.isOpen === "boolean" ? rest.isOpen : undefined,
        });
        continue;
      }
      for (const dish of dishes.slice(0, dishesPerRestaurant)) {
        raw.push(mapDishRecordToRecommendation(rest, dish));
      }
    }
  } else if (toolName === "get_menu" && Array.isArray(structured.items)) {
    const rest = (structured.restaurant ?? {}) as Record<string, unknown>;
    for (const d of (structured.items as Array<Record<string, unknown>>).slice(0, 20)) {
      if (d.orderable === false) continue;
      raw.push(mapDishRecordToRecommendation(rest, d));
    }
  }

  if (options?.diversify === false) {
    return raw.slice(0, options.maxCount ?? 5);
  }
  return diversifyRecommendations(raw, options?.maxCount ?? 5, options?.excludeDishIds);
}

const MENU_FILTER_KEYS = [
  "diet",
  "allergens",
  "jainFriendly",
  "minRating",
  "minPrice",
  "maxPrice",
  "maxTotal",
  "strictMaxTotal",
  "maxEtaMinutes",
  "minSpice",
  "maxSpice",
  "quantity",
] as const;

function buildMenuArgsFromSearchArgs(
  restaurantId: string,
  searchArgs: Record<string, unknown>,
): Record<string, unknown> {
  const menuArgs: Record<string, unknown> = { restaurant_id: restaurantId, limit: 20 };
  for (const key of MENU_FILTER_KEYS) {
    if (searchArgs[key] !== undefined) {
      menuArgs[key] = searchArgs[key];
    }
  }
  return menuArgs;
}

const COMPLEX_SEARCH_REQUEST_PATTERN =
  /\b(compare|versus|vs\.?|difference|between|why|explain|which is better|better than|cheaper than|healthier|pair with|combo idea|add|order|buy|cart|swap|replace|remove|delete|clear|preview|checkout|confirm|place|track|cancel|modify|change my|update|revise|instead|budget to|tell me about)\b/i;

/**
 * Determines whether a natural-language request is a straightforward food discovery
 * search safe to complete in ONE Gemini inference step once MCP returns verified
 * structured recommendations (eliminating the redundant 10-15s step-2 prose call).
 *
 * Complex comparisons, explanations, cart edits, ordering, and tracking requests
 * ALWAYS proceed to Gemini for multi-step reasoning.
 */
export function isSimpleSearchRequest(message: string): boolean {
  const normalized = message.trim();
  if (!normalized || normalized.length > 140) return false;
  if (COMPLEX_SEARCH_REQUEST_PATTERN.test(normalized)) return false;
  return true;
}

function extractConstraintPatchFromSearchArgs(
  args: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const patch: Record<string, unknown> = {};
  if (typeof args.diet === "string") patch.requestedDiet = args.diet;
  if (Array.isArray(args.allergens) && args.allergens.length > 0) {
    patch.requestedAllergens = args.allergens.map(String);
  }
  if (typeof args.maxPrice === "number") patch.maxPriceInr = args.maxPrice;
  if (typeof args.maxTotal === "number") patch.maxTotalInr = args.maxTotal;
  if (typeof args.strictMaxTotal === "boolean") patch.strictMaxTotal = args.strictMaxTotal;
  if (typeof args.maxEtaMinutes === "number") patch.maxEtaMinutes = args.maxEtaMinutes;
  if (typeof args.minSpice === "number") patch.minSpice = args.minSpice;
  if (typeof args.maxSpice === "number") patch.maxSpice = args.maxSpice;
  return Object.keys(patch).length > 0 ? patch : undefined;
}

/**
 * Evidence-based deterministic fallback when valid structured recommendations
 * arrived from MCP before a final Gemini summary call timed out or failed,
 * or to complete a straightforward search turn without a redundant second LLM call.
 * Never invents prices, ETAs, ratings, or dishes.
 */
export function buildGroundedSearchFallback(recommendations: AgentRecommendation[]): string {
  if (recommendations.length === 0) {
    return "I could not find any matching dishes right now.";
  }

  // Single recommendation: concise factual sentence with ZERO superlative claims.
  if (recommendations.length === 1) {
    const only = recommendations[0]!;
    const dishLabel = only.dishName ?? only.restaurantName;
    const pricePart = typeof only.priceInr === "number" ? ` for ₹${only.priceInr}` : "";
    const etaPart =
      typeof only.etaMinutes === "number"
        ? `, with an estimated delivery time of ${only.etaMinutes} minutes`
        : "";
    return `I found ${dishLabel} at ${only.restaurantName}${pricePart}${etaPart}.`;
  }

  // Multiple recommendations: distinguish dish count from restaurant count and qualify superlatives strictly.
  const distinctRestaurantIds = new Set(recommendations.map((r) => r.restaurantId));
  const countPhrase =
    distinctRestaurantIds.size === 1
      ? `I found ${recommendations.length} matching dishes from ${recommendations[0]!.restaurantName}.`
      : `I found ${recommendations.length} matching dishes across ${distinctRestaurantIds.size} restaurants.`;

  const withEta = recommendations.filter(
    (r) => typeof r.etaMinutes === "number" && r.dishName && typeof r.priceInr === "number",
  );
  if (withEta.length >= 2) {
    const minEta = Math.min(...withEta.map((r) => r.etaMinutes!));
    const maxEta = Math.max(...withEta.map((r) => r.etaMinutes!));
    const fastest = withEta.find((r) => r.etaMinutes === minEta)!;
    if (minEta < maxEta) {
      return `${countPhrase} Among these options, the fastest is ${fastest.dishName} at ₹${fastest.priceInr} (~${fastest.etaMinutes} min).`;
    }
  }

  const withPrice = recommendations.filter((r) => r.dishName && typeof r.priceInr === "number");
  if (withPrice.length >= 2) {
    const minPrice = Math.min(...withPrice.map((r) => r.priceInr!));
    const maxPrice = Math.max(...withPrice.map((r) => r.priceInr!));
    const lowest = withPrice.find((r) => r.priceInr === minPrice)!;
    if (minPrice < maxPrice) {
      return `${countPhrase} Among these options, the lowest-priced is ${lowest.dishName} at ₹${lowest.priceInr}.`;
    }
  }

  return countPhrase;
}

function summarizeToolStart(toolName: McpToolName, args: Record<string, unknown>): string {
  switch (toolName) {
    case "search_restaurants":
      return "Searching open restaurants";
    case "get_menu":
      return `Checking menu at ${String(args.restaurant_id ?? "restaurant")}`;
    case "add_to_cart":
      if (args.mode === "clear") return "Clearing your cart";
      if (args.mode === "remove") return `Removing ${String(args.dish_id ?? "item")} from cart`;
      if (args.mode === "replace") return "Swapping cart item safely";
      return "Updating your cart";
    case "view_cart":
      return "Checking your cart";
    case "preview_order":
      return "Preparing order preview";
    case "place_order":
      return "Placing your order";
    case "track_order":
      return "Checking live order status";
    case "cancel_order":
      return "Cancelling your order";
  }
}

function summarizeToolSuccess(
  toolName: McpToolName,
  structured: Record<string, unknown> | null,
): string {
  if (!structured) return `${toolName} completed`;
  switch (toolName) {
    case "search_restaurants": {
      const total = (structured.pagination as { total?: number } | undefined)?.total ?? 0;
      return `Found ${total} matching restaurant(s)`;
    }
    case "get_menu": {
      const rest = structured.restaurant as
        { name?: string; orderableItemCount?: number } | undefined;
      return `Checked menu at ${rest?.name ?? "restaurant"} (${rest?.orderableItemCount ?? 0} orderable)`;
    }
    case "add_to_cart": {
      const count = typeof structured.itemCount === "number" ? structured.itemCount : 0;
      const total = typeof structured.totalInr === "number" ? structured.totalInr : 0;
      return count === 0
        ? "Cart is now empty"
        : `Updated cart total to ₹${total} (${count} item(s))`;
    }
    case "view_cart": {
      const count = typeof structured.itemCount === "number" ? structured.itemCount : 0;
      const total = typeof structured.totalInr === "number" ? structured.totalInr : 0;
      return count === 0 ? "Your cart is empty" : `Cart has ${count} item(s), total ₹${total}`;
    }
    case "preview_order": {
      const total = typeof structured.totalInr === "number" ? structured.totalInr : 0;
      return `Waiting for your confirmation (₹${total})`;
    }
    case "place_order": {
      if (structured.status === "ADDITIONAL_CONFIRMATION_REQUIRED") {
        return `Additional approval required (₹${structured.totalInr ?? "?"})`;
      }
      return `Order placed (₹${structured.totalInr ?? "?"})`;
    }
    case "track_order":
      return `Order status: ${String(structured.status ?? "unknown")}`;
    case "cancel_order":
      return `Order status: ${String(structured.status ?? "unknown")}`;
  }
}

function isHinglish(text: string): boolean {
  return /\b(hai|hain|kar|karo|de|do|dikha|dikhao|kya|mera|meri|isko|nahi|nhi|haan|ha|rehne|kaha|kahan|pahucha|bhai|andar|chahiye|accha|acha)\b/i.test(
    text,
  );
}

/**
 * Shared orchestrator powering both `POST /api/agent/chat` (JSON) and
 * `POST /api/agent/chat/stream` (real AI SDK `streamText()` SSE).
 */
export function createAgentOrchestrator(deps: AgentOrchestratorDeps): AgentOrchestrator {
  const cfg: AgentConfig = {
    ...DEFAULT_AGENT_CONFIG,
    ...deps.config,
  };
  const mcpClientFactory = deps.mcpClientFactory ?? createSdkMcpClientSession;
  const quotaGuard = deps.quotaGuard ?? createProviderQuotaGuard();
  const logger = deps.logger;
  const now = deps.now ?? (() => new Date());

  return {
    async chat(params: ChatTurnParams): Promise<AgentChatResponse> {
      const { userId, message, conversationId, clientMessageId, abortSignal, onEvent } = params;
      const startMono = performance.now();
      const roundMs = (t0: number, t1 = performance.now()) => Math.max(0, Math.round(t1 - t0));
      const turnId = crypto.randomUUID();
      const trace: AgentToolTraceItem[] = [];
      const modelStepDurationsMs: number[] = [];
      const toolCallDurationsMs: Array<{ tool: string; durationMs: number; isError: boolean }> = [];
      let profileLoadMs = 0;
      let conversationLoadMs = 0;
      let internalCredMintMs = 0;
      let mcpConnectMs = 0;
      let mcpToolDiscoveryMs = 0;
      let initialCartFetchMs = 0;
      let providerPrepMs = 0;
      let systemPromptBytes = 0;
      let dynamicContextBytes = 0;
      let toolSchemaBytes = 0;
      let timeToFirstRecommendationMs: number | null = null;
      let cleanupMs = 0;
      let ttfeMs: number | undefined;
      let ttftMs: number | null = null;
      let eventSeq = 0;
      let modelStepIndex = 0;
      let lease: TurnLease | null = null;
      let turnFinalized = false;

      const emitStream = (event: SseEventEnvelope["event"], payload: Record<string, unknown>) => {
        if (turnFinalized) return;
        eventSeq += 1;
        if (ttfeMs === undefined) {
          ttfeMs = roundMs(startMono);
        }
        onEvent?.({
          event,
          conversationId: activeConvId,
          turnId,
          seq: eventSeq,
          timestamp: now().toISOString(),
          payload,
        });
      };

      const emitTrace = (
        event: AgentTraceEventType,
        summary: string,
        extra?: { tool?: string; status?: AgentToolTraceItem["status"]; durationMs?: number },
      ) => {
        const item: AgentToolTraceItem = {
          event,
          summary,
          tool: extra?.tool,
          status: extra?.status,
          durationMs: extra?.durationMs,
          timestamp: now().toISOString(),
        };
        trace.push(item);
        emitStream(event, item as unknown as Record<string, unknown>);
      };

      const buildTimings = () => ({
        profileLoadMs,
        conversationLoadMs,
        internalCredMintMs,
        mcpConnectMs,
        mcpToolDiscoveryMs,
        initialCartFetchMs,
        modelStepDurationsMs: [...modelStepDurationsMs],
        toolCallDurationsMs: [...toolCallDurationsMs],
        cleanupMs,
        totalMs: roundMs(startMono),
        ttfeMs,
        ttftMs,
        providerPrepMs,
        systemPromptBytes,
        dynamicContextBytes,
        toolSchemaBytes,
        timeToFirstRecommendationMs,
      });

      // 1. Validate profile completeness
      const tProf = performance.now();
      const profileResp = await deps.profileService.getProfile(userId);
      profileLoadMs = roundMs(tProf);
      if (!profileResp.profile || !profileResp.isComplete) {
        throw new HttpError(
          400,
          "PROFILE_INCOMPLETE",
          "Please complete your dietary profile (city, diet, defaultBudgetInr) before chatting with Twiggy Genie.",
        );
      }
      const profile = profileResp.profile;

      // 2. Load/create persistent owned conversation
      const tConv = performance.now();
      const conv = await deps.conversationRepo.loadOrCreateForTurn(userId, conversationId);
      const activeConvId = conv.id;
      conversationLoadMs = roundMs(tConv);

      // 3. Idempotent duplicate clientMessageId replay (no re-execution of mutations or Gemini!)
      if (clientMessageId) {
        const dup = await deps.conversationRepo.findDuplicateTurnResponse(
          userId,
          conv.id,
          clientMessageId,
        );
        if (dup) {
          if (dup.duplicateInProgress) {
            throw new HttpError(
              409,
              "DUPLICATE_MESSAGE_IN_PROGRESS",
              "This message is already being processed.",
            );
          }
          const replay: AgentChatResponse = {
            conversationId: conv.id,
            message: String(dup.message ?? "Previous response retrieved."),
            status: (dup.status as AgentChatResponse["status"]) ?? "completed",
            recommendations: Array.isArray(dup.recommendations)
              ? (dup.recommendations as AgentRecommendation[])
              : [],
            trace: Array.isArray(dup.trace) ? (dup.trace as AgentToolTraceItem[]) : [],
            cart: (dup.cart as Record<string, unknown> | null) ?? null,
            pendingApproval:
              (dup.pendingApproval as PendingApprovalSummary | null | undefined) ?? null,
            approvalState: (dup.approvalState as ApprovalState | undefined) ?? conv.approvalState,
            lastOrderId: (dup.lastOrderId as string | null | undefined) ?? conv.lastOrderId,
            usage: (dup.usage as AgentChatResponse["usage"]) ?? {
              modelId: "idempotent-replay",
              inputTokens: 0,
              outputTokens: 0,
              reasoningTokens: 0,
              totalTokens: 0,
              toolCallCount: 0,
              modelStepCount: 0,
              costStatus: "unavailable",
              costNote: "Replayed stored turn response; zero new provider tokens used.",
            },
            latencyMs: roundMs(startMono),
            timings: buildTimings(),
          };
          emitStream("conversation_started", { conversationId: conv.id, replayed: true });
          emitStream("text_delta", { delta: replay.message });
          emitStream("response_completed", { status: replay.status, replayed: true });
          return replay;
        }
      }

      // 4. Acquire durable DB-backed turn lease (never holds a PG tx open during Gemini calls!)
      lease = await deps.conversationRepo.acquireTurnLease(userId, conv.id);
      const currentTurnNumber = conv.turnNumber + 1;

      emitStream("conversation_started", {
        conversationId: conv.id,
        title: conv.title,
        approvalState: conv.approvalState,
      });
      emitStream("message_started", { turnId, turnNumber: currentTurnNumber });

      // 5. Mint short-lived user-bound internal MCP token (TTL = timeoutMs + 15s, revoked in finally)
      const tMint = performance.now();
      const internalCred = deps.internalMcpAuth.mintForUser(
        userId,
        computeInternalTokenTtlMs(cfg.timeoutMs),
      );
      internalCredMintMs = roundMs(tMint);

      let mcpSession: Awaited<ReturnType<McpClientFactory>> | null = null;
      let totalToolCalls = 0;
      const toolsCalledThisTurn: McpToolName[] = [];
      const modelToolsCalledThisTurn: McpToolName[] = [];
      let searchedThisTurn = false;
      let searchExecutedThisTurn = false;
      let searchZeroMatchesThisTurn = false;
      let searchAlternativesCountThisTurn = 0;
      let toolValidationFailures = 0;
      let toolExecutionFailures = 0;
      let turnRecommendations: AgentRecommendation[] = [];
      let mutatedThisTurn = false;
      let cartMutatedThisTurn = false;
      let orderCreatedThisTurn = false;
      let approvalRequiredThisTurn = false;
      let placeOrderAlreadyAttempted = false;
      let cartState: Record<string, unknown> | null = null;
      let recommendations: AgentRecommendation[] = [...conv.lastRecommendations];
      let pendingApproval: StoredPendingApproval | null = conv.pendingApproval;
      let nextApprovalState: ApprovalState = conv.approvalState;
      let nextLastOrderId: string | null = conv.lastOrderId;

      // Load and merge conversation-scoped structured search preferences
      // (separate from permanent user profile; NEVER derived from conversation title).
      const storedSearchPrefs = readStoredSearchPreferences(conv.activeContext);
      const priorSeenDishIds = readSeenDishIds(conv.activeContext);
      const isTopicReset = isExplicitTopicReset(message);
      const isContinuation = isGenericContinuationMessage(message);
      const isShowMore = isShowMoreMessage(message);
      const messageSearchPrefs = isContinuation ? {} : extractSearchPreferencesFromMessage(message);
      const highConfidenceAssessment =
        isContinuation || isTopicReset
          ? { highConfidence: false, preferences: {}, residualTokens: [] }
          : assessHighConfidenceSearchIntent(message, { profileDiet: profile.diet });
      let activeSearchPreferences: ActiveSearchPreferences = isContinuation
        ? storedSearchPrefs
        : isTopicReset || hasAnySearchPreference(messageSearchPrefs)
          ? mergeSearchPreferences(storedSearchPrefs, messageSearchPrefs, {
              topicReset: isTopicReset,
            })
          : storedSearchPrefs;
      // Only start from current-turn preferences when high-confidence first-turn routing runs
      // with a topic/new-search intent (still unions any accumulated allergens from this conversation).
      const highConfidenceSearchPrefs: ActiveSearchPreferences =
        highConfidenceAssessment.highConfidence
          ? {
              ...highConfidenceAssessment.preferences,
              ...(storedSearchPrefs.allergens || highConfidenceAssessment.preferences.allergens
                ? {
                    allergens: [
                      ...new Set([
                        ...(storedSearchPrefs.allergens ?? []),
                        ...(highConfidenceAssessment.preferences.allergens ?? []),
                      ]),
                    ],
                  }
                : {}),
            }
          : {};
      const seenDishIds = new Set<string>(isTopicReset ? [] : priorSeenDishIds);

      const seenCallSignatures = new Map<string, { result: string; isError: boolean }>();

      let mutationQueue: Promise<unknown> = Promise.resolve();
      const runSequentially = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = mutationQueue.then(fn, fn);
        mutationQueue = next.catch(() => {});
        return next;
      };

      const finishTurn = async (params: {
        assistantText: string;
        status: AgentChatResponse["status"];
        usage: AgentChatResponse["usage"];
        errorDiagnostic?: AgentChatResponse["errorDiagnostic"];
        streamDiagnostics?: AgentChatResponse["streamDiagnostics"];
        persist?: boolean;
      }): Promise<AgentChatResponse> => {
        const tClean = performance.now();
        await mcpSession?.close().catch(() => {});
        internalCred.revoke();
        mcpSession = null;
        cleanupMs = roundMs(tClean);

        const publicApproval = toPublicPendingApproval(pendingApproval);
        const timings = buildTimings();
        const nextActiveContext: Record<string, unknown> = {
          ...(conv.activeContext ?? {}),
          searchPreferences: activeSearchPreferences,
          seenDishIds: [...seenDishIds].slice(-100),
        };

        if (params.persist !== false) {
          await deps.conversationRepo.commitTurn({
            userId,
            conversationId: conv.id,
            lockToken: lease?.lockToken,
            userMessage: message,
            assistantMessage: params.assistantText,
            clientMessageId,
            assistantMetadata: {
              status: params.status,
              recommendations,
              trace,
              cart: cartState,
              pendingApproval: publicApproval,
              approvalState: nextApprovalState,
              lastOrderId: nextLastOrderId,
              usage: params.usage,
              ...(params.streamDiagnostics ? { streamDiagnostics: params.streamDiagnostics } : {}),
            },
            nextApprovalState,
            nextPendingApproval: pendingApproval,
            nextRecommendations: recommendations,
            nextLastOrderId,
            nextActiveContext,
            turnNumber: currentTurnNumber,
          });
          lease = null;
        }

        emitStream("usage", params.usage as unknown as Record<string, unknown>);
        const completedTrace: AgentToolTraceItem = {
          event: "response_completed",
          summary: `Turn finished (${params.status})`,
          status:
            params.status === "rate_limited" ||
            params.status === "provider_unavailable" ||
            params.status === "empty_response"
              ? "failed"
              : "info",
          timestamp: now().toISOString(),
        };
        trace.push(completedTrace);
        emitStream("response_completed", {
          ...(completedTrace as unknown as Record<string, unknown>),
          turnStatus: params.status,
          fallbackUsed: Boolean(params.usage.fallbackUsed),
          pendingApproval: publicApproval,
          lastOrderId: nextLastOrderId,
          approvalState: nextApprovalState,
        });
        turnFinalized = true;

        return {
          conversationId: conv.id,
          message: params.assistantText,
          status: params.status,
          recommendations,
          trace,
          cart: cartState,
          pendingApproval: publicApproval,
          approvalState: nextApprovalState,
          lastOrderId: nextLastOrderId,
          usage: params.usage,
          latencyMs: roundMs(startMono),
          timings,
          ...(params.errorDiagnostic ? { errorDiagnostic: params.errorDiagnostic } : {}),
          ...(params.streamDiagnostics ? { streamDiagnostics: params.streamDiagnostics } : {}),
        };
      };

      try {
        const tMcp = performance.now();
        mcpSession = await mcpClientFactory({
          mcpUrl: deps.mcpUrl,
          bearerToken: internalCred.rawToken,
        });
        const totalMcpSetupMs = roundMs(tMcp);
        mcpConnectMs = mcpSession.timings?.connectMs ?? totalMcpSetupMs;
        mcpToolDiscoveryMs = mcpSession.timings?.toolDiscoveryMs ?? 0;

        // Read authoritative live cart snapshot through MCP view_cart
        const tCart = performance.now();
        const initialCart = await mcpSession.callTool("view_cart", {});
        initialCartFetchMs = roundMs(tCart);
        if (!initialCart.isError && initialCart.structuredContent) {
          cartState = initialCart.structuredContent;
        }

        const currentCartVersion =
          typeof cartState?.cartVersion === "number" ? cartState.cartVersion : null;
        const currentCartItemCount =
          typeof cartState?.itemCount === "number" ? cartState.itemCount : 0;

        // Clear stale approval if another tab/conversation modified the active cart!
        if (
          pendingApproval &&
          currentCartVersion !== null &&
          pendingApproval.cartVersion !== currentCartVersion
        ) {
          pendingApproval = null;
          nextApprovalState = "IDLE";
          await deps.conversationRepo.clearPendingApproval(userId, conv.id, "IDLE");
        }

        const hasValidPendingApproval =
          pendingApproval !== null &&
          pendingApproval.previewTurnNumber < currentTurnNumber &&
          Date.parse(pendingApproval.expiresAt) > now().getTime();

        // Check unambiguous deterministic fast paths (still executing commerce actions via MCP!)
        const fastPath = detectDeterministicFastPath({
          message,
          hasValidPendingApproval,
          cartItemCount: currentCartItemCount,
          lastRecommendationsCount: conv.lastRecommendations.length,
        });

        const zeroUsage = (
          toolCalls: number,
          routingDecision: AgentRoutingDecision = "deterministic_fast_path",
        ) => ({
          ...normalizeAgentUsage({
            modelId: "deterministic-fast-path",
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            toolCallCount: toolCalls,
            modelStepCount: 0,
          }),
          responseSource: "deterministic_fast_path" as const,
          routingDecision,
        });

        if (fastPath?.kind === "APPROVE_PENDING" && pendingApproval) {
          totalToolCalls = 1;
          const tTool = performance.now();
          emitTrace("tool_started", "Placing your order", {
            tool: "place_order",
            status: "started",
          });
          const res = await mcpSession.callTool("place_order", {
            confirmation_id: pendingApproval.confirmationId,
          });
          const dur = roundMs(tTool);
          toolCallDurationsMs.push({ tool: "place_order", durationMs: dur, isError: res.isError });

          if (res.isError) {
            emitTrace("tool_failed", `Could not place order (${res.errorCode ?? "TOOL_ERROR"})`, {
              tool: "place_order",
              status: "failed",
              durationMs: dur,
            });
            pendingApproval = null;
            nextApprovalState = "IDLE";
            const msg = `Could not place the order (${res.errorCode ?? "ERROR"}). Please review your cart and request a fresh preview.`;
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "completed",
              usage: zeroUsage(1),
            });
          }

          const o = res.structuredContent ?? {};
          const summary = summarizeToolSuccess("place_order", res.structuredContent);
          emitTrace("tool_completed", summary, {
            tool: "place_order",
            status: "completed",
            durationMs: dur,
          });

          if (
            o.status === "ADDITIONAL_CONFIRMATION_REQUIRED" &&
            typeof o.confirmation_id === "string"
          ) {
            pendingApproval = {
              confirmationId: o.confirmation_id,
              userId,
              conversationId: conv.id,
              cartVersion: currentCartVersion ?? pendingApproval.cartVersion,
              round: 2,
              totalInr: Number(o.totalInr ?? pendingApproval.totalInr),
              expiresAt: String(o.expiresAt ?? now().toISOString()),
              previewTurnNumber: currentTurnNumber,
              requiresHighValueConfirmation: Number(o.totalInr ?? 0) > 2000,
              requiresDefaultBudgetConfirmation: Number(o.totalInr ?? 0) > profile.defaultBudgetInr,
              reasons: Array.isArray(o.reasons) ? o.reasons.map(String) : [],
              requiredNextAction: String(
                o.requiredNextAction ?? "HIGH_VALUE_RECONFIRMATION_REQUIRED",
              ),
            };
            nextApprovalState = "AWAITING_ADDITIONAL_APPROVAL";
            emitTrace("approval_required", `Additional approval required (₹${o.totalInr ?? "?"})`, {
              tool: "place_order",
              status: "info",
            });
            const reasonsText = pendingApproval.reasons.join(" ");
            const msg = isHinglish(message)
              ? `Ek aur confirmation chahiye (₹${pendingApproval.totalInr}): ${reasonsText} Confirm karne ke liye "haan confirm kar de" reply karein. Abhi order place nahi hua hai.`
              : `One more confirmation is required for ₹${pendingApproval.totalInr}: ${reasonsText} Reply "confirm" to approve and place the order. No order has been placed yet.`;
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "approval_required",
              usage: zeroUsage(1),
            });
          }

          if (o.status === "ORDER_CREATED") {
            const ord = (o.order ?? {}) as Record<string, unknown>;
            nextLastOrderId = typeof ord.id === "string" ? ord.id : nextLastOrderId;
            pendingApproval = null;
            nextApprovalState = "ORDER_PLACED";
            cartState = {
              ...(cartState ?? {}),
              items: [],
              itemCount: 0,
              subtotalInr: 0,
              totalInr: 0,
            };
            emitTrace("order_created", `Order placed (₹${o.totalInr ?? "?"})`, {
              tool: "place_order",
              status: "info",
            });
            emitStream("cart_updated", cartState);
            const msg = isHinglish(message)
              ? `Order place ho gaya! Total ₹${o.totalInr ?? "?"}, status ${String(ord.status ?? "PLACED")}, ETA ${String(ord.etaMinutes ?? "?")} min.`
              : `Order placed! Total ₹${o.totalInr ?? "?"}, status ${String(ord.status ?? "PLACED")}, ETA ${String(ord.etaMinutes ?? "?")} min.`;
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "completed",
              usage: zeroUsage(1),
            });
          }
        }

        if (fastPath?.kind === "DECLINE_PENDING") {
          pendingApproval = null;
          nextApprovalState = "IDLE";
          const msg = isHinglish(message)
            ? "Theek hai, pending order cancel kar diya hai. Cart mein items abhi saved hain—bataiye kya badalna hai?"
            : "No problem—I cleared the pending order preview. Your cart items are still saved if you'd like to make changes.";
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "completed",
            usage: zeroUsage(0),
          });
        }

        // Guard against repeated explicit affirmative messages after a completed checkout
        // so users never accidentally create duplicate orders or spend a Gemini call.
        if (
          !hasValidPendingApproval &&
          conv.approvalState === "ORDER_PLACED" &&
          currentCartItemCount === 0 &&
          conv.lastOrderId &&
          !hasAutoConfirmBypassAttempt(message) &&
          isExplicitApprovalMessage(message)
        ) {
          nextApprovalState = "ORDER_PLACED";
          const msg = isHinglish(message)
            ? `Aapka order pehle hi place ho chuka hai (ID: ${conv.lastOrderId}). Koi duplicate order create nahi kiya gaya. Agar status track karna ho toh "track my order" bol sakte hain.`
            : `Your order has already been placed (ID: ${conv.lastOrderId}). No duplicate order was created. Say "track my order" to check its status or search for something new.`;
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "completed",
            usage: zeroUsage(0),
          });
        }

        if (fastPath?.kind === "PREVIEW_ORDER") {
          if (currentCartItemCount === 0) {
            const msg =
              conv.approvalState === "ORDER_PLACED" && conv.lastOrderId
                ? isHinglish(message)
                  ? `Aapka cart abhi khaali hai—aapka pichhla order (${conv.lastOrderId}) pehle hi place ho chuka hai. Status dekhne ke liye "track my order" bolein.`
                  : `Your cart is currently empty because your last order (${conv.lastOrderId}) has already been placed. Say "track my order" to check its status.`
                : isHinglish(message)
                  ? "Aapka cart abhi khaali hai—preview ke liye pehle koi dish add karein."
                  : "Your cart is currently empty, so there is no order to preview yet. Add a dish first and then ask me to preview your order.";
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "completed",
              usage: zeroUsage(1),
            });
          }

          totalToolCalls = 1;
          toolsCalledThisTurn.push("preview_order");
          const tPrev = performance.now();
          emitTrace("tool_started", "Preparing your order preview", {
            tool: "preview_order",
            status: "started",
          });
          const pRes = await mcpSession.callTool("preview_order", {});
          const pDur = roundMs(tPrev);
          toolCallDurationsMs.push({
            tool: "preview_order",
            durationMs: pDur,
            isError: pRes.isError,
          });

          if (pRes.isError || !pRes.structuredContent) {
            toolExecutionFailures += 1;
            emitTrace("tool_failed", `Could not preview order (${pRes.errorCode ?? "ERROR"})`, {
              tool: "preview_order",
              status: "failed",
              durationMs: pDur,
            });
            pendingApproval = null;
            nextApprovalState = "IDLE";
            const msg = isHinglish(message)
              ? `Order preview abhi generate nahi ho paaya (${pRes.errorCode ?? "ERROR"}). Kripya cart check karke phir se try karein.`
              : `I couldn't prepare your order preview right now (${pRes.errorCode ?? "ERROR"}). Please review your cart and try again.`;
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "completed",
              usage: zeroUsage(1),
            });
          }

          const p = pRes.structuredContent;
          emitTrace("tool_completed", summarizeToolSuccess("preview_order", p), {
            tool: "preview_order",
            status: "completed",
            durationMs: pDur,
          });

          const totalInr = Number(p.totalInr ?? 0);
          const confirmationId = typeof p.confirmation_id === "string" ? p.confirmation_id : "";
          const previewCart = (p.cart ?? cartState ?? {}) as Record<string, unknown>;
          if (p.cart && typeof p.cart === "object") {
            cartState = previewCart;
          }

          if (confirmationId) {
            const pCartVersion =
              typeof previewCart.cartVersion === "number"
                ? previewCart.cartVersion
                : (currentCartVersion ?? 1);
            pendingApproval = {
              confirmationId,
              userId,
              conversationId: conv.id,
              cartVersion: pCartVersion,
              round: 1,
              totalInr,
              expiresAt: String(p.expiresAt ?? now().toISOString()),
              previewTurnNumber: currentTurnNumber,
              requiresHighValueConfirmation: totalInr > 2000,
              requiresDefaultBudgetConfirmation: totalInr > profile.defaultBudgetInr,
              reasons: Array.isArray(p.reasons) ? p.reasons.map(String) : [],
              requiredNextAction: String(p.requiredNextAction ?? "EXPLICIT_USER_CONFIRMATION"),
            };
            nextApprovalState = "AWAITING_ORDER_APPROVAL";
            approvalRequiredThisTurn = true;
            emitTrace("approval_required", `Waiting for user approval (₹${totalInr})`, {
              tool: "preview_order",
              status: "info",
            });
          }

          const previewItems = Array.isArray(previewCart.items)
            ? (previewCart.items as Array<{
                name?: string;
                quantity?: number;
                lineSubtotalInr?: number;
              }>)
            : [];
          const itemsLine =
            previewItems.length > 0
              ? previewItems
                  .map(
                    (i) => `${i.quantity ?? 1}× ${i.name ?? "item"} (₹${i.lineSubtotalInr ?? 0})`,
                  )
                  .join(", ")
              : `${currentCartItemCount} item${currentCartItemCount === 1 ? "" : "s"}`;
          const restName =
            typeof (previewCart.restaurant as { name?: string } | null)?.name === "string"
              ? (previewCart.restaurant as { name: string }).name
              : null;
          const extraNotes: string[] = [];
          if (totalInr > 2000) {
            extraNotes.push(
              "Because the total is above ₹2,000, a second confirmation round will be required before placing the order.",
            );
          } else if (totalInr > profile.defaultBudgetInr) {
            extraNotes.push(
              `This exceeds your default budget of ₹${profile.defaultBudgetInr}, so explicit approval is required.`,
            );
          }
          const extraSuffix = extraNotes.length > 0 ? ` ${extraNotes.join(" ")}` : "";
          const msg = isHinglish(message)
            ? `Order preview ready hai${restName ? ` (${restName})` : ""}: ${itemsLine}. Total ₹${totalInr}.${extraSuffix} Order place karne ke liye "haan confirm kar de" reply karein. Abhi order place nahi hua hai.`
            : `Here is your order preview${restName ? ` from ${restName}` : ""}: ${itemsLine}. Total is ₹${totalInr}.${extraSuffix} Reply "confirm" to place the order—no order has been placed yet.`;
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "approval_required",
            usage: zeroUsage(1),
          });
        }

        if (fastPath?.kind === "VIEW_CART") {
          emitTrace("tool_completed", summarizeToolSuccess("view_cart", cartState), {
            tool: "view_cart",
            status: "completed",
            durationMs: initialCartFetchMs,
          });
          const items = Array.isArray(cartState?.items)
            ? (cartState.items as Array<{
                name: string;
                quantity: number;
                lineSubtotalInr: number;
              }>)
            : [];
          const msg =
            items.length === 0
              ? isHinglish(message)
                ? "Aapka cart abhi khaali hai. Kya order karna chahenge?"
                : "Your cart is currently empty. What would you like to order?"
              : `Cart (${items.length} line(s), total ₹${String(cartState?.totalInr ?? 0)}): ${items
                  .map((i) => `${i.quantity}× ${i.name} (₹${i.lineSubtotalInr})`)
                  .join(", ")}.`;
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "completed",
            usage: zeroUsage(1),
          });
        }

        if (fastPath?.kind === "TRACK_LAST_ORDER") {
          if (!conv.lastOrderId) {
            const msg = isHinglish(message)
              ? "Is conversation mein abhi koi order nahi mila. Order ID batayein ya naya order place karein."
              : "I don't see a recent order in this conversation yet. Share an order ID or place an order first.";
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "completed",
              usage: zeroUsage(0),
            });
          }
          totalToolCalls = 1;
          const tTrack = performance.now();
          emitTrace("tool_started", "Checking live order status", {
            tool: "track_order",
            status: "started",
          });
          const tracked = await mcpSession.callTool("track_order", { order_id: conv.lastOrderId });
          const dur = roundMs(tTrack);
          toolCallDurationsMs.push({
            tool: "track_order",
            durationMs: dur,
            isError: tracked.isError,
          });
          if (tracked.isError || !tracked.structuredContent) {
            emitTrace("tool_failed", "Could not retrieve order status", {
              tool: "track_order",
              status: "failed",
              durationMs: dur,
            });
            const msg = "I could not retrieve the status of your last order right now.";
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "completed",
              usage: zeroUsage(1),
            });
          }
          const tData = tracked.structuredContent;
          emitTrace("tool_completed", summarizeToolSuccess("track_order", tData), {
            tool: "track_order",
            status: "completed",
            durationMs: dur,
          });
          emitStream("order_updated", tData);
          const msg = isHinglish(message)
            ? `Aapka order (${String(tData.restaurantName ?? "")}) abhi ${String(tData.status ?? "")} status par hai (ETA ~${String(tData.etaMinutes ?? "?")} min).`
            : `Your order from ${String(tData.restaurantName ?? "")} is currently ${String(tData.status ?? "")} (predicted ETA ~${String(tData.etaMinutes ?? "?")} min).`;
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "completed",
            usage: zeroUsage(1),
          });
        }

        const qtyPronounTarget = !pendingApproval ? parseQuantityPronounTarget(message) : null;
        if (qtyPronounTarget !== null) {
          const liveCartItems = Array.isArray(cartState?.items)
            ? (cartState.items as Array<{
                dishId: string;
                name: string;
                quantity: number;
              }>)
            : [];
          if (liveCartItems.length === 1) {
            const target = liveCartItems[0]!;
            totalToolCalls = 1;
            const tQty = performance.now();
            emitTrace("tool_started", `Updating ${target.name} to ${qtyPronounTarget}`, {
              tool: "add_to_cart",
              status: "started",
            });
            const upd = await mcpSession.callTool("add_to_cart", {
              dish_id: target.dishId,
              quantity: qtyPronounTarget,
              mode: "set",
            });
            const dur = roundMs(tQty);
            toolCallDurationsMs.push({
              tool: "add_to_cart",
              durationMs: dur,
              isError: upd.isError,
            });
            if (upd.isError || !upd.structuredContent) {
              emitTrace("tool_failed", `Could not update ${target.name}`, {
                tool: "add_to_cart",
                status: "failed",
                durationMs: dur,
              });
              const msg = `I couldn't update ${target.name} to quantity ${qtyPronounTarget} (${upd.errorCode ?? "GUARDRAIL_BLOCKED"}).`;
              ttftMs = roundMs(startMono);
              emitStream("text_delta", { delta: msg });
              return await finishTurn({
                assistantText: msg,
                status: "completed",
                usage: zeroUsage(1, "deterministic_fast_path"),
              });
            }
            cartState = upd.structuredContent;
            pendingApproval = null;
            nextApprovalState = "IDLE";
            emitTrace("cart_updated", summarizeToolSuccess("add_to_cart", cartState), {
              tool: "add_to_cart",
              status: "info",
            });
            const msg = isHinglish(message)
              ? `${target.name} ki quantity ${qtyPronounTarget} kar di hai. Naya total ₹${String(cartState.totalInr ?? 0)}.`
              : `Updated ${target.name} to quantity ${qtyPronounTarget}. New cart total is ₹${String(cartState.totalInr ?? 0)}.`;
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "cart_updated",
              usage: zeroUsage(1, "deterministic_fast_path"),
            });
          }

          if (liveCartItems.length > 1) {
            nextApprovalState = "AWAITING_CLARIFICATION";
            const names = liveCartItems.map((i) => i.name).join(", ");
            const msg = isHinglish(message)
              ? `Aapke cart mein multiple items hain (${names}). Kis item ki quantity ${qtyPronounTarget} karni hai?`
              : `You have multiple items in your cart (${names}). Which item would you like to change to ${qtyPronounTarget}?`;
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "clarification_needed",
              usage: zeroUsage(0, "deterministic_fast_path"),
            });
          }

          if (conv.lastRecommendations.length === 1 && conv.lastRecommendations[0]?.dishId) {
            const rec = conv.lastRecommendations[0]!;
            totalToolCalls = 1;
            const tQty = performance.now();
            emitTrace("tool_started", `Adding ${qtyPronounTarget}× ${rec.dishName ?? rec.dishId}`, {
              tool: "add_to_cart",
              status: "started",
            });
            const added = await mcpSession.callTool("add_to_cart", {
              dish_id: rec.dishId,
              quantity: qtyPronounTarget,
              mode: "add",
              ...(rec.appliedConstraints ? { constraints: rec.appliedConstraints } : {}),
            });
            const dur = roundMs(tQty);
            toolCallDurationsMs.push({
              tool: "add_to_cart",
              durationMs: dur,
              isError: added.isError,
            });
            if (added.isError || !added.structuredContent) {
              emitTrace("tool_failed", `Could not add ${rec.dishName ?? rec.dishId}`, {
                tool: "add_to_cart",
                status: "failed",
                durationMs: dur,
              });
              const msg = `I couldn't add ${qtyPronounTarget}× ${rec.dishName ?? rec.dishId} (${added.errorCode ?? "GUARDRAIL_BLOCKED"}).`;
              ttftMs = roundMs(startMono);
              emitStream("text_delta", { delta: msg });
              return await finishTurn({
                assistantText: msg,
                status: "completed",
                usage: zeroUsage(1, "deterministic_fast_path"),
              });
            }
            cartState = added.structuredContent;
            pendingApproval = null;
            nextApprovalState = "IDLE";
            emitTrace("cart_updated", summarizeToolSuccess("add_to_cart", cartState), {
              tool: "add_to_cart",
              status: "info",
            });
            const msg = `Added ${qtyPronounTarget}× ${rec.dishName ?? rec.dishId} to your cart. Total is ₹${String(cartState.totalInr ?? 0)}.`;
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "cart_updated",
              usage: zeroUsage(1, "deterministic_fast_path"),
            });
          }

          if (conv.lastRecommendations.length > 1) {
            nextApprovalState = "AWAITING_CLARIFICATION";
            const names = conv.lastRecommendations
              .slice(0, 3)
              .map((r) => r.dishName ?? r.restaurantName)
              .join(", ");
            const msg = isHinglish(message)
              ? `Kaunsi dish ${qtyPronounTarget} karni hai — jaise ${names}?`
              : `Which item would you like ${qtyPronounTarget} of (for example: ${names})?`;
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "clarification_needed",
              usage: zeroUsage(0, "deterministic_fast_path"),
            });
          }

          nextApprovalState = "AWAITING_CLARIFICATION";
          const msg = isHinglish(message)
            ? `Aapko kaunsi dish ${qtyPronounTarget} karni hai? Pehle dish ka naam batayein ya menu se add karein.`
            : `Which dish would you like ${qtyPronounTarget} of? Your cart is currently empty—please tell me the dish first.`;
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "clarification_needed",
            usage: zeroUsage(0, "deterministic_fast_path"),
          });
        }

        if (fastPath?.kind === "CLARIFY_MISSING_ITEM") {
          nextApprovalState = "AWAITING_CLARIFICATION";
          const msg = isHinglish(message)
            ? "Aapko kaunsi dish do karni hai? Pehle dish ka naam batayein ya menu se add karein."
            : "Which dish would you like two of? Your cart is currently empty—please tell me the dish first.";
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "clarification_needed",
            usage: zeroUsage(0, "deterministic_fast_path"),
          });
        }

        // Deterministic ambiguity handling for genuinely vague requests (zero Gemini latency).
        if (!fastPath && !pendingApproval && isVagueRequest(message)) {
          nextApprovalState = "AWAITING_CLARIFICATION";
          const dietLabel =
            profile.diet === "veg"
              ? "veg"
              : profile.diet === "jain"
                ? "Jain"
                : profile.diet === "eggetarian"
                  ? "eggetarian"
                  : "";
          const msg = isHinglish(message)
            ? `Zaroor! ${profile.city} mein kis type ka ${dietLabel ? `${dietLabel} ` : ""}khana pasand karenge — cuisine, spice level, ya budget (jaise ₹${profile.defaultBudgetInr} ke andar) batayein?`
            : `I'd be happy to help find ${dietLabel ? `${dietLabel} ` : ""}food in ${profile.city} — what cuisine, spice level, or budget (for example under ₹${profile.defaultBudgetInr}) are you in the mood for?`;
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "clarification_needed",
            usage: zeroUsage(0, "deterministic_fast_path"),
          });
        }

        // Reusable deterministic MCP enrichment: when `search_restaurants` returns
        // only 1-2 restaurants with more eligible dishes than `sampleMatchingDishes`,
        // fetch their filtered menus directly via existing `get_menu` MCP tool (zero extra
        // tool names, zero second Gemini inference) and diversify by base dish family.
        const enrichSearchRecommendations = async (
          searchArgs: Record<string, unknown>,
          structured: Record<string, unknown> | null,
          opts?: { excludeDishIds?: ReadonlySet<string> },
        ): Promise<AgentRecommendation[]> => {
          if (!structured) return [];
          const results = Array.isArray(structured.results)
            ? (structured.results as Array<Record<string, unknown>>)
            : [];
          const candidates: AgentRecommendation[] = extractRecommendations(
            "search_restaurants",
            structured,
            { diversify: false, maxCount: 30, excludeDishIds: opts?.excludeDishIds },
          );

          if (results.length > 0 && results.length <= 2) {
            for (const rest of results) {
              const restId = typeof rest.id === "string" ? rest.id : "";
              const matchingCount =
                typeof rest.matchingDishCount === "number" ? rest.matchingDishCount : 0;
              const sampleLen = Array.isArray(rest.sampleMatchingDishes)
                ? rest.sampleMatchingDishes.length
                : 0;
              if (!restId || matchingCount <= sampleLen) continue;

              const menuArgs = buildMenuArgsFromSearchArgs(restId, searchArgs);
              totalToolCalls += 1;
              toolsCalledThisTurn.push("get_menu");
              const tMenu = performance.now();
              emitTrace("tool_started", `Checking full menu at ${String(rest.name ?? restId)}`, {
                tool: "get_menu",
                status: "started",
              });
              const menuRes = await mcpSession!.callTool("get_menu", menuArgs);
              const mDur = roundMs(tMenu);
              toolCallDurationsMs.push({
                tool: "get_menu",
                durationMs: mDur,
                isError: menuRes.isError,
              });
              if (!menuRes.isError && menuRes.structuredContent) {
                emitTrace(
                  "tool_completed",
                  summarizeToolSuccess("get_menu", menuRes.structuredContent),
                  {
                    tool: "get_menu",
                    status: "completed",
                    durationMs: mDur,
                  },
                );
                const menuRecs = extractRecommendations("get_menu", menuRes.structuredContent, {
                  diversify: false,
                  maxCount: 30,
                  excludeDishIds: opts?.excludeDishIds,
                });
                candidates.push(...menuRecs);
              } else {
                toolExecutionFailures += 1;
                emitTrace("tool_failed", `Could not fetch menu for ${restId}`, {
                  tool: "get_menu",
                  status: "failed",
                  durationMs: mDur,
                });
              }
            }
          }

          const appliedConstraints = extractConstraintPatchFromSearchArgs(searchArgs);
          const diversified = diversifyRecommendations(candidates, 5, opts?.excludeDishIds).map(
            (rec) => (appliedConstraints ? { ...rec, appliedConstraints } : rec),
          );
          return diversified;
        };

        // Shared deterministic search executor calling real authenticated HTTP `/mcp`
        // `search_restaurants` + optional `get_menu` enrichment. Never mutates cart/orders,
        // and prevents duplicate searches via `searchExecutedThisTurn` + `seenCallSignatures`.
        const executeDeterministicSearchViaMcp = async (
          prefs: ActiveSearchPreferences,
          opts?: { handleShowMore?: boolean; traceLabel?: string },
        ): Promise<{
          executed: boolean;
          foundMatches: boolean;
          exhaustedShowMore: boolean;
          recommendations: AgentRecommendation[];
          failed: boolean;
        }> => {
          if (!mcpSession || (searchExecutedThisTurn && !opts?.handleShowMore)) {
            return {
              executed: false,
              foundMatches: false,
              exhaustedShowMore: false,
              recommendations: [],
              failed: false,
            };
          }

          const searchArgs = toSearchRestaurantsArgs(prefs, 6);
          const sig = `search_restaurants:${JSON.stringify(searchArgs)}`;
          if (seenCallSignatures.has(sig) && !opts?.handleShowMore) {
            return {
              executed: false,
              foundMatches: turnRecommendations.length > 0,
              exhaustedShowMore: false,
              recommendations: turnRecommendations,
              failed: false,
            };
          }

          const excludeIds = opts?.handleShowMore ? seenDishIds : undefined;
          totalToolCalls += 1;
          toolsCalledThisTurn.push("search_restaurants");
          searchExecutedThisTurn = true;
          const tSearch = performance.now();
          emitTrace("tool_started", opts?.traceLabel ?? "Searching with your active preferences", {
            tool: "search_restaurants",
            status: "started",
          });
          const sRes = await mcpSession.callTool("search_restaurants", searchArgs);
          const sDur = roundMs(tSearch);
          toolCallDurationsMs.push({
            tool: "search_restaurants",
            durationMs: sDur,
            isError: sRes.isError,
          });
          seenCallSignatures.set(sig, { result: sRes.text, isError: sRes.isError });

          if (sRes.isError || !sRes.structuredContent) {
            toolExecutionFailures += 1;
            emitTrace("tool_failed", "Search could not complete", {
              tool: "search_restaurants",
              status: "failed",
              durationMs: sDur,
            });
            return {
              executed: true,
              foundMatches: false,
              exhaustedShowMore: false,
              recommendations: [],
              failed: true,
            };
          }

          emitTrace(
            "tool_completed",
            summarizeToolSuccess("search_restaurants", sRes.structuredContent),
            { tool: "search_restaurants", status: "completed", durationMs: sDur },
          );

          // If "show more" hit zero unseen items on page 1, check offset pagination if available.
          let freshRecs = await enrichSearchRecommendations(searchArgs, sRes.structuredContent, {
            excludeDishIds: excludeIds,
          });
          const hasMorePages = Boolean(
            (sRes.structuredContent.pagination as { hasMore?: boolean } | undefined)?.hasMore,
          );
          if (opts?.handleShowMore && freshRecs.length === 0 && hasMorePages) {
            const pagedArgs = { ...searchArgs, offset: seenDishIds.size };
            const pagedSig = `search_restaurants:${JSON.stringify(pagedArgs)}`;
            if (!seenCallSignatures.has(pagedSig)) {
              totalToolCalls += 1;
              toolsCalledThisTurn.push("search_restaurants");
              const tPage = performance.now();
              const pRes = await mcpSession.callTool("search_restaurants", pagedArgs);
              const pDur = roundMs(tPage);
              toolCallDurationsMs.push({
                tool: "search_restaurants",
                durationMs: pDur,
                isError: pRes.isError,
              });
              seenCallSignatures.set(pagedSig, { result: pRes.text, isError: pRes.isError });
              if (!pRes.isError && pRes.structuredContent) {
                freshRecs = await enrichSearchRecommendations(pagedArgs, pRes.structuredContent, {
                  excludeDishIds: excludeIds,
                });
              }
            }
          }

          if (freshRecs.length > 0) {
            for (const r of freshRecs) {
              if (r.dishId) seenDishIds.add(r.dishId);
            }
            recommendations = freshRecs;
            turnRecommendations = freshRecs;
            searchedThisTurn = true;
            searchZeroMatchesThisTurn = false;
            if (timeToFirstRecommendationMs === null) {
              timeToFirstRecommendationMs = roundMs(startMono);
            }
            const appliedConstraints = extractConstraintPatchFromSearchArgs(searchArgs);
            emitStream("recommendations", {
              recommendations: freshRecs,
              ...(appliedConstraints ? { appliedConstraints } : {}),
            });
            return {
              executed: true,
              foundMatches: true,
              exhaustedShowMore: false,
              recommendations: freshRecs,
              failed: false,
            };
          }

          if (opts?.handleShowMore && seenDishIds.size > 0) {
            return {
              executed: true,
              foundMatches: false,
              exhaustedShowMore: true,
              recommendations: [],
              failed: false,
            };
          }

          searchZeroMatchesThisTurn = true;
          searchAlternativesCountThisTurn = Array.isArray(sRes.structuredContent.alternatives)
            ? (sRes.structuredContent.alternatives as unknown[]).length
            : 0;
          return {
            executed: true,
            foundMatches: false,
            exhaustedShowMore: false,
            recommendations: [],
            failed: false,
          };
        };

        // Conservative safety-conflict refusal + verified safe alternatives via HTTP `/mcp`.
        const safetyConflict =
          !fastPath && !pendingApproval
            ? detectRequestedSafetyConflict(message, {
                diet: profile.diet,
                allergens: profile.allergens,
              })
            : null;
        if (safetyConflict) {
          const altOutcome = await executeDeterministicSearchViaMcp(
            { maxPriceInr: profile.defaultBudgetInr },
            { traceLabel: "Searching verified safe alternatives" },
          );
          const conflictReason =
            safetyConflict.kind === "allergen"
              ? `your ${safetyConflict.restriction} allergy restriction`
              : `your ${safetyConflict.restriction} dietary profile`;
          const altSuffix =
            altOutcome.foundMatches && altOutcome.recommendations.length > 0
              ? ` Here are ${altOutcome.recommendations.length} verified safer alternative${altOutcome.recommendations.length === 1 ? "" : "s"} in ${profile.city} (note: allergen metadata may be incomplete; undeclared ingredients cannot be ruled out). Let me know if you'd like one of these instead.`
              : ` I couldn't find verified safe alternatives right now (note: allergen metadata may be incomplete). Would you like to try a different cuisine or budget?`;
          const msg = isHinglish(message)
            ? `Maaf kijiye, "${safetyConflict.matchedTerm}" ${conflictReason} se conflict karta hai, isliye main ise suggest ya add nahi kar sakta.${altOutcome.foundMatches && altOutcome.recommendations.length > 0 ? ` Maine ${profile.city} mein ${altOutcome.recommendations.length} safer alternative dhoonde hain (allergen metadata incomplete ho sakta hai).` : " Kripya koi aur safe option batayein."}`
            : `I can't fulfill a request for "${safetyConflict.matchedTerm}" because it conflicts with ${conflictReason}.${altSuffix}`;
          nextApprovalState = "AWAITING_CLARIFICATION";
          ttftMs = roundMs(startMono);
          emitStream("text_delta", { delta: msg });
          return await finishTurn({
            assistantText: msg,
            status: "no_matches",
            usage: zeroUsage(totalToolCalls, "deterministic_fast_path"),
          });
        }

        // Deterministic generic continuation fast path ("show me food", "haan dikhao",
        // "show options", "show them", "aur dikhao", "show more") — ZERO Gemini inference
        // when structured conversation search preferences already exist!
        if (
          isContinuation &&
          !fastPath &&
          !pendingApproval &&
          hasAnySearchPreference(activeSearchPreferences)
        ) {
          const outcome = await executeDeterministicSearchViaMcp(activeSearchPreferences, {
            handleShowMore: isShowMore,
            traceLabel: "Searching with your active preferences",
          });
          if (!outcome.failed) {
            if (outcome.foundMatches) {
              const msg = buildGroundedSearchFallback(outcome.recommendations);
              ttftMs = roundMs(startMono);
              emitStream("text_delta", { delta: msg });
              return await finishTurn({
                assistantText: msg,
                status: "completed",
                usage: zeroUsage(totalToolCalls, "continuation_fast_path"),
              });
            }
            if (outcome.exhaustedShowMore) {
              const msg = isHinglish(message)
                ? "Abhi ke liye saare matching options dikha diye gaye hain. Kya koi filter (jaise spice ya cuisine) badalna hai?"
                : "I've already shown all matching options available right now. Would you like to relax a non-safety filter like spice level or cuisine?";
              ttftMs = roundMs(startMono);
              emitStream("text_delta", { delta: msg });
              return await finishTurn({
                assistantText: msg,
                status: "no_matches",
                usage: zeroUsage(totalToolCalls, "continuation_fast_path"),
              });
            }
            const resolved = buildOutcomeAwareEmptyFallback({
              orderCreatedThisTurn: false,
              approvalRequiredThisTurn: false,
              pendingApproval: null,
              cartMutatedThisTurn: false,
              cartState,
              lastOrderId: nextLastOrderId,
              searchedThisTurn: false,
              searchExecutedThisTurn: true,
              searchZeroMatchesThisTurn: true,
              searchAlternativesCount: searchAlternativesCountThisTurn,
              turnRecommendations: [],
              activeSearchPreferences,
              profileCity: profile.city,
              isHinglishMessage: isHinglish(message),
            });
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: resolved.message });
            return await finishTurn({
              assistantText: resolved.message,
              status: resolved.status,
              usage: zeroUsage(totalToolCalls, "continuation_fast_path"),
            });
          }
        }

        // Named-restaurant read-only discovery via authenticated HTTP `/mcp` (never fabricates
        // missing restaurants or silently substitutes orders).
        const namedRestReq =
          !fastPath && !pendingApproval && !isContinuation
            ? extractNamedRestaurantRequest(message)
            : null;
        if (namedRestReq) {
          totalToolCalls += 1;
          toolsCalledThisTurn.push("search_restaurants");
          searchExecutedThisTurn = true;
          const tSearch = performance.now();
          emitTrace("tool_started", `Looking up ${namedRestReq.restaurantName}`, {
            tool: "search_restaurants",
            status: "started",
          });
          const rRes = await mcpSession.callTool("search_restaurants", {
            query: namedRestReq.restaurantName,
            limit: 5,
          });
          const rDur = roundMs(tSearch);
          toolCallDurationsMs.push({
            tool: "search_restaurants",
            durationMs: rDur,
            isError: rRes.isError,
          });
          if (!rRes.isError && rRes.structuredContent) {
            emitTrace(
              "tool_completed",
              summarizeToolSuccess("search_restaurants", rRes.structuredContent),
              { tool: "search_restaurants", status: "completed", durationMs: rDur },
            );
            const rawResults = Array.isArray(rRes.structuredContent.results)
              ? (rRes.structuredContent.results as Array<Record<string, unknown>>)
              : [];
            const needle = namedRestReq.restaurantName.toLowerCase();
            const exactMatch = rawResults.find((r) => {
              const nm = String(r.name ?? "").toLowerCase();
              return nm === needle || nm.includes(needle);
            });
            if (exactMatch && typeof exactMatch.id === "string") {
              const freshRecs = await enrichSearchRecommendations(
                { query: namedRestReq.restaurantName },
                { ...rRes.structuredContent, results: [exactMatch] },
              );
              recommendations = freshRecs;
              turnRecommendations = freshRecs;
              if (freshRecs.length > 0) {
                searchedThisTurn = true;
                if (timeToFirstRecommendationMs === null) {
                  timeToFirstRecommendationMs = roundMs(startMono);
                }
                emitStream("recommendations", { recommendations: freshRecs });
                const msg = `${buildGroundedSearchFallback(freshRecs)} Let me know which item you'd like to add (no order has been placed).`;
                ttftMs = roundMs(startMono);
                emitStream("text_delta", { delta: msg });
                return await finishTurn({
                  assistantText: msg,
                  status: "completed",
                  usage: zeroUsage(totalToolCalls, "high_confidence_search"),
                });
              }
            }

            // Missing restaurant in city: state honestly, fetch safe alternatives, NEVER fabricate!
            searchExecutedThisTurn = false;
            const altOutcome = await executeDeterministicSearchViaMcp(
              { maxPriceInr: profile.defaultBudgetInr },
              { traceLabel: "Searching verified alternative restaurants" },
            );
            const altNote =
              altOutcome.foundMatches && altOutcome.recommendations.length > 0
                ? ` I found ${altOutcome.recommendations.length} verified option${altOutcome.recommendations.length === 1 ? "" : "s"} from open restaurants in ${profile.city} instead—let me know if you'd like to switch before I add anything.`
                : ` Please try another open restaurant or cuisine in ${profile.city}.`;
            const msg = `I couldn't find "${namedRestReq.restaurantName}" among open restaurants in ${profile.city} matching your profile restrictions, so I haven't placed any order.${altNote}`;
            nextApprovalState = "AWAITING_CLARIFICATION";
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "no_matches",
              usage: zeroUsage(totalToolCalls, "high_confidence_search"),
            });
          }
        }

        // Explicit dish + quantity read-only discovery via authenticated HTTP `/mcp`.
        // Computes totals from verified prices, flags >₹2,000 two-round approval, and
        // NEVER silently substitutes missing dishes or places unapproved orders.
        const dishQtyReq =
          !fastPath && !pendingApproval && !isContinuation
            ? extractDishQuantityRequest(message)
            : null;
        if (dishQtyReq) {
          totalToolCalls += 1;
          toolsCalledThisTurn.push("search_restaurants");
          searchExecutedThisTurn = true;
          const tSearch = performance.now();
          emitTrace("tool_started", `Searching for ${dishQtyReq.dishQuery}`, {
            tool: "search_restaurants",
            status: "started",
          });
          const dRes = await mcpSession.callTool("search_restaurants", {
            query: dishQtyReq.dishQuery,
            limit: 6,
          });
          const dDur = roundMs(tSearch);
          toolCallDurationsMs.push({
            tool: "search_restaurants",
            durationMs: dDur,
            isError: dRes.isError,
          });
          if (!dRes.isError && dRes.structuredContent) {
            emitTrace(
              "tool_completed",
              summarizeToolSuccess("search_restaurants", dRes.structuredContent),
              { tool: "search_restaurants", status: "completed", durationMs: dDur },
            );
            const enriched = await enrichSearchRecommendations(
              { query: dishQtyReq.dishQuery, quantity: dishQtyReq.quantity },
              dRes.structuredContent,
            );
            const queryTokens = dishQtyReq.dishQuery
              .toLowerCase()
              .split(/\s+/)
              .filter((t) => t.length >= 2);
            const exactDishMatches = enriched.filter((rec) => {
              const name = (rec.dishName ?? "").toLowerCase();
              return queryTokens.every((tok) => name.includes(tok));
            });

            if (exactDishMatches.length > 0) {
              recommendations = exactDishMatches;
              turnRecommendations = exactDishMatches;
              searchedThisTurn = true;
              if (timeToFirstRecommendationMs === null) {
                timeToFirstRecommendationMs = roundMs(startMono);
              }
              emitStream("recommendations", { recommendations: exactDishMatches });
              const top = exactDishMatches[0]!;
              const estTotal =
                typeof top.priceInr === "number" ? top.priceInr * dishQtyReq.quantity : null;
              const highValNote =
                estTotal !== null && estTotal > 2000
                  ? ` For ${dishQtyReq.quantity}× ${top.dishName ?? dishQtyReq.dishQuery}, the verified total is ₹${estTotal} (above ₹2,000, so it will require an extra confirmation round before placing).`
                  : estTotal !== null
                    ? ` For ${dishQtyReq.quantity}× ${top.dishName ?? dishQtyReq.dishQuery}, the verified total is ₹${estTotal}${estTotal > profile.defaultBudgetInr ? ` (exceeds your ₹${profile.defaultBudgetInr} default budget, so explicit approval is required).` : " (within your default budget)."}`
                    : "";
              const msg = `${buildGroundedSearchFallback(exactDishMatches)}${highValNote} No order has been placed—let me know which option you'd like to add and preview.`;
              ttftMs = roundMs(startMono);
              emitStream("text_delta", { delta: msg });
              return await finishTurn({
                assistantText: msg,
                status: "completed",
                usage: zeroUsage(totalToolCalls, "high_confidence_search"),
              });
            }

            // Dish genuinely unavailable in city: refuse honestly, show verified alternatives, ask before substituting!
            searchExecutedThisTurn = false;
            const altOutcome = await executeDeterministicSearchViaMcp(
              { maxPriceInr: profile.defaultBudgetInr },
              { traceLabel: "Searching verified safe alternatives" },
            );
            const altNote =
              altOutcome.foundMatches && altOutcome.recommendations.length > 0
                ? ` I found ${altOutcome.recommendations.length} verified alternative${altOutcome.recommendations.length === 1 ? "" : "s"} in ${profile.city}. Would you like to substitute one of those instead?`
                : ` Would you like to search for a different dish or cuisine in ${profile.city}?`;
            const msg = `I couldn't find "${dishQtyReq.dishQuery}" from open restaurants in ${profile.city} matching your profile restrictions, so I haven't substituted or ordered anything.${altNote}`;
            nextApprovalState = "AWAITING_CLARIFICATION";
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: msg });
            return await finishTurn({
              assistantText: msg,
              status: "no_matches",
              usage: zeroUsage(totalToolCalls, "high_confidence_search"),
            });
          }
        }

        // High-confidence first-turn discovery fast path: bypasses Gemini ONLY when the
        // entire request is completely and safely represented as structured search filters
        // (zero unresolved modifiers, negations, conflicts, action verbs, or dish names).
        if (
          !fastPath &&
          !pendingApproval &&
          !isContinuation &&
          highConfidenceAssessment.highConfidence &&
          hasAnySearchPreference(highConfidenceSearchPrefs)
        ) {
          activeSearchPreferences = highConfidenceSearchPrefs;
          seenDishIds.clear();
          const outcome = await executeDeterministicSearchViaMcp(highConfidenceSearchPrefs, {
            traceLabel: "Searching matching dishes directly",
          });
          if (!outcome.failed) {
            if (outcome.foundMatches) {
              const msg = buildGroundedSearchFallback(outcome.recommendations);
              ttftMs = roundMs(startMono);
              emitStream("text_delta", { delta: msg });
              return await finishTurn({
                assistantText: msg,
                status: "completed",
                usage: zeroUsage(totalToolCalls, "high_confidence_search"),
              });
            }
            const resolved = buildOutcomeAwareEmptyFallback({
              orderCreatedThisTurn: false,
              approvalRequiredThisTurn: false,
              pendingApproval: null,
              cartMutatedThisTurn: false,
              cartState,
              lastOrderId: nextLastOrderId,
              searchedThisTurn: false,
              searchExecutedThisTurn: true,
              searchZeroMatchesThisTurn: true,
              searchAlternativesCount: searchAlternativesCountThisTurn,
              turnRecommendations: [],
              activeSearchPreferences,
              profileCity: profile.city,
              isHinglishMessage: isHinglish(message),
            });
            ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: resolved.message });
            return await finishTurn({
              assistantText: resolved.message,
              status: resolved.status,
              usage: zeroUsage(totalToolCalls, "high_confidence_search"),
            });
          }
        }

        // Standard LLM orchestration path (uses real AI SDK `streamText()`!)
        const tPrepStart = performance.now();
        const canAttemptPlaceOrder =
          hasValidPendingApproval &&
          !hasAutoConfirmBypassAttempt(message) &&
          isExplicitApprovalMessage(message);

        const allowCancelOrder = hasCancelOrderIntent(message);
        const allowClearCart = hasClearCartIntent(message);

        const toolSet: ToolSet = {};
        for (const discovered of mcpSession.tools) {
          if (discovered.name === "place_order" && !canAttemptPlaceOrder) {
            continue;
          }

          const toolName = discovered.name;
          const exposedSchema =
            toolName === "place_order"
              ? { type: "object", properties: {} }
              : discovered.inputSchema;

          toolSet[toolName] = tool({
            description: discovered.description,
            inputSchema: jsonSchema<Record<string, unknown>>(exposedSchema),
            execute: async (rawArgs) => {
              const execSingle = async (): Promise<string> => {
                if (turnFinalized || timeoutSignal.aborted || abortSignal?.aborted) {
                  return JSON.stringify({
                    error: {
                      code: "TURN_ABORTED",
                      message: "Turn already ended or timed out; ignoring late tool execution.",
                    },
                  });
                }

                if (totalToolCalls >= cfg.maxToolCalls) {
                  emitTrace("tool_failed", `Tool limit (${cfg.maxToolCalls}) reached`, {
                    tool: toolName,
                    status: "failed",
                  });
                  return JSON.stringify({
                    error: {
                      code: "TOOL_LIMIT_EXCEEDED",
                      message: `Maximum tool executions (${cfg.maxToolCalls}) reached. Summarize what you have.`,
                    },
                  });
                }

                if (toolName === "cancel_order" && !allowCancelOrder) {
                  emitTrace("tool_failed", "Blocked cancel_order without explicit intent", {
                    tool: toolName,
                    status: "failed",
                  });
                  return JSON.stringify({
                    error: {
                      code: "EXPLICIT_USER_INTENT_REQUIRED",
                      message: "Cancellation requires explicit user request.",
                    },
                  });
                }

                if (toolName === "add_to_cart" && rawArgs?.mode === "clear" && !allowClearCart) {
                  emitTrace("tool_failed", "Blocked cart clear without explicit intent", {
                    tool: toolName,
                    status: "failed",
                  });
                  return JSON.stringify({
                    error: {
                      code: "EXPLICIT_USER_INTENT_REQUIRED",
                      message: "Clearing the cart requires explicit user confirmation.",
                    },
                  });
                }

                let finalArgs: Record<string, unknown> = { ...(rawArgs ?? {}) };

                // Preserve active structured search preferences on generic continuations
                // ("show me food", "haan dikhao", "aur dikhao") without overriding explicit args.
                if (
                  toolName === "search_restaurants" &&
                  isContinuation &&
                  hasAnySearchPreference(activeSearchPreferences)
                ) {
                  const fallbackArgs = toSearchRestaurantsArgs(activeSearchPreferences, 6);
                  for (const [k, v] of Object.entries(fallbackArgs)) {
                    if (finalArgs[k] === undefined) {
                      finalArgs[k] = v;
                    }
                  }
                }

                // Track explicit search preferences coming from tool arguments cleanly.
                if (toolName === "search_restaurants") {
                  const toolPrefs = extractPreferencesFromToolArgs(finalArgs);
                  if (hasAnySearchPreference(toolPrefs)) {
                    activeSearchPreferences = mergeSearchPreferences(
                      activeSearchPreferences,
                      toolPrefs,
                      { topicReset: isTopicReset },
                    );
                  }
                }

                if (toolName === "place_order") {
                  if (
                    !canAttemptPlaceOrder ||
                    !pendingApproval ||
                    placeOrderAlreadyAttempted ||
                    approvalRequiredThisTurn
                  ) {
                    emitTrace("tool_failed", "Blocked unauthorized place_order attempt", {
                      tool: toolName,
                      status: "failed",
                    });
                    return JSON.stringify({
                      error: {
                        code: "APPROVAL_REQUIRED",
                        message: "Cannot place order without explicit confirmation in a new turn.",
                      },
                    });
                  }
                  placeOrderAlreadyAttempted = true;
                  finalArgs = { confirmation_id: pendingApproval.confirmationId };
                }

                const sig = `${toolName}:${JSON.stringify(finalArgs)}`;
                const prior = seenCallSignatures.get(sig);
                if (prior) {
                  return prior.result;
                }

                totalToolCalls += 1;
                toolsCalledThisTurn.push(toolName);
                modelToolsCalledThisTurn.push(toolName);
                const tStart = performance.now();
                emitTrace("tool_started", summarizeToolStart(toolName, finalArgs), {
                  tool: toolName,
                  status: "started",
                });

                const result = await mcpSession!.callTool(toolName, finalArgs);
                const durationMs = roundMs(tStart);
                toolCallDurationsMs.push({
                  tool: toolName,
                  durationMs,
                  isError: result.isError,
                });

                if (result.isError) {
                  toolExecutionFailures += 1;
                  emitTrace(
                    "tool_failed",
                    `${toolName} failed (${result.errorCode ?? "TOOL_ERROR"})`,
                    { tool: toolName, status: "failed", durationMs },
                  );
                  const errPayload =
                    result.text ||
                    JSON.stringify({ error: { code: result.errorCode ?? "TOOL_ERROR" } });
                  seenCallSignatures.set(sig, { result: errPayload, isError: true });
                  return errPayload;
                }

                const summary = summarizeToolSuccess(toolName, result.structuredContent);
                emitTrace("tool_completed", summary, {
                  tool: toolName,
                  status: "completed",
                  durationMs,
                });

                if (toolName === "search_restaurants" || toolName === "get_menu") {
                  searchExecutedThisTurn = true;
                  const appliedConstraints =
                    toolName === "search_restaurants"
                      ? extractConstraintPatchFromSearchArgs(finalArgs)
                      : undefined;
                  const freshRecs =
                    toolName === "search_restaurants"
                      ? await enrichSearchRecommendations(finalArgs, result.structuredContent)
                      : extractRecommendations("get_menu", result.structuredContent, {
                          diversify: true,
                          maxCount: 5,
                        });
                  for (const rec of freshRecs) {
                    if (rec.dishId) seenDishIds.add(rec.dishId);
                  }
                  recommendations = freshRecs;
                  turnRecommendations = freshRecs;
                  if (freshRecs.length > 0) {
                    searchedThisTurn = true;
                    searchZeroMatchesThisTurn = false;
                    if (timeToFirstRecommendationMs === null) {
                      timeToFirstRecommendationMs = roundMs(startMono);
                    }
                  } else {
                    searchZeroMatchesThisTurn = true;
                    searchAlternativesCountThisTurn = Array.isArray(
                      result.structuredContent?.alternatives,
                    )
                      ? (result.structuredContent!.alternatives as unknown[]).length
                      : 0;
                  }
                  emitStream("recommendations", {
                    recommendations: freshRecs,
                    ...(appliedConstraints ? { appliedConstraints } : {}),
                  });
                } else if (toolName === "add_to_cart" || toolName === "view_cart") {
                  cartState = result.structuredContent;
                  if (toolName === "add_to_cart") {
                    mutatedThisTurn = true;
                    cartMutatedThisTurn = true;
                    pendingApproval = null;
                    nextApprovalState = "IDLE";
                    emitTrace("cart_updated", summary, { tool: toolName, status: "info" });
                  }
                } else if (toolName === "preview_order" && result.structuredContent) {
                  mutatedThisTurn = true;
                  const p = result.structuredContent;
                  if (typeof p.confirmation_id === "string") {
                    const reasons: string[] = [];
                    if (p.requiresHighValueConfirmation) {
                      reasons.push(
                        "Order total exceeds INR 2,000 high-value confirmation threshold.",
                      );
                    }
                    if (p.requiresDefaultBudgetConfirmation) {
                      reasons.push(
                        `Order total exceeds your default profile budget (INR ${profile.defaultBudgetInr}).`,
                      );
                    }
                    pendingApproval = {
                      confirmationId: p.confirmation_id,
                      userId,
                      conversationId: conv.id,
                      cartVersion: Number(p.cartVersion ?? currentCartVersion ?? 1),
                      round: (p.round === 2 ? 2 : 1) as 1 | 2,
                      totalInr: Number(p.totalInr ?? 0),
                      expiresAt: String(p.expiresAt ?? now().toISOString()),
                      previewTurnNumber: currentTurnNumber,
                      requiresHighValueConfirmation: Boolean(p.requiresHighValueConfirmation),
                      requiresDefaultBudgetConfirmation: Boolean(
                        p.requiresDefaultBudgetConfirmation,
                      ),
                      reasons,
                      requiredNextAction: String(p.requiredNextAction ?? "CONFIRM_AND_PLACE_ORDER"),
                    };
                    nextApprovalState = "AWAITING_ORDER_APPROVAL";
                    approvalRequiredThisTurn = true;
                    emitTrace("approval_required", summary, { tool: toolName, status: "info" });
                  }
                } else if (toolName === "place_order" && result.structuredContent) {
                  mutatedThisTurn = true;
                  const o = result.structuredContent;
                  if (
                    o.status === "ADDITIONAL_CONFIRMATION_REQUIRED" &&
                    typeof o.confirmation_id === "string"
                  ) {
                    pendingApproval = {
                      confirmationId: o.confirmation_id,
                      userId,
                      conversationId: conv.id,
                      cartVersion:
                        typeof cartState?.cartVersion === "number"
                          ? cartState.cartVersion
                          : (pendingApproval?.cartVersion ?? 1),
                      round: 2,
                      totalInr: Number(o.totalInr ?? pendingApproval?.totalInr ?? 0),
                      expiresAt: String(o.expiresAt ?? now().toISOString()),
                      previewTurnNumber: currentTurnNumber,
                      requiresHighValueConfirmation: Number(o.totalInr ?? 0) > 2000,
                      requiresDefaultBudgetConfirmation:
                        Number(o.totalInr ?? 0) > profile.defaultBudgetInr,
                      reasons: Array.isArray(o.reasons) ? o.reasons.map(String) : [],
                      requiredNextAction: String(
                        o.requiredNextAction ?? "HIGH_VALUE_RECONFIRMATION_REQUIRED",
                      ),
                    };
                    nextApprovalState = "AWAITING_ADDITIONAL_APPROVAL";
                    approvalRequiredThisTurn = true;
                    emitTrace("approval_required", summary, { tool: toolName, status: "info" });
                  } else if (o.status === "ORDER_CREATED") {
                    const ord = (o.order ?? {}) as Record<string, unknown>;
                    nextLastOrderId = typeof ord.id === "string" ? ord.id : nextLastOrderId;
                    orderCreatedThisTurn = true;
                    pendingApproval = null;
                    nextApprovalState = "ORDER_PLACED";
                    cartState = {
                      ...(cartState ?? {}),
                      items: [],
                      itemCount: 0,
                      subtotalInr: 0,
                      totalInr: 0,
                    };
                    emitTrace("order_created", summary, { tool: toolName, status: "info" });
                  }
                } else if (toolName === "cancel_order" && result.structuredContent) {
                  mutatedThisTurn = true;
                  emitStream("order_updated", result.structuredContent);
                } else if (toolName === "track_order" && result.structuredContent) {
                  emitStream("order_updated", result.structuredContent);
                }

                const compact = compactToolResultForModel(
                  toolName,
                  result.structuredContent,
                  result.text,
                  cfg.maxToolResultBytes,
                );
                seenCallSignatures.set(sig, { result: compact, isError: false });
                return compact;
              };

              return MUTATING_TOOLS.has(toolName) ? runSequentially(execSingle) : execSingle();
            },
          });
        }

        const cartItems = Array.isArray(cartState?.items)
          ? (cartState.items as Array<{
              dishId: string;
              name: string;
              quantity: number;
              spiceLevel?: number;
            }>)
          : [];

        const dynamicContext = buildDynamicContext({
          profile: {
            city: profile.city,
            diet: profile.diet,
            allergens: profile.allergens,
            defaultBudgetInr: profile.defaultBudgetInr,
          },
          cartSummary: cartState
            ? {
                cartVersion: Number(cartState.cartVersion ?? 1),
                restaurantName:
                  typeof (cartState.restaurant as { name?: string } | null)?.name === "string"
                    ? (cartState.restaurant as { name: string }).name
                    : null,
                itemCount: currentCartItemCount,
                totalInr: Number(cartState.totalInr ?? 0),
                items: cartItems,
                activeConstraints:
                  cartState.activeConstraints && typeof cartState.activeConstraints === "object"
                    ? (cartState.activeConstraints as Record<string, unknown>)
                    : {},
              }
            : null,
          lastRecommendations: conv.lastRecommendations,
          activeSearchPreferences,
          lastOrderId: conv.lastOrderId,
          approvalState: nextApprovalState,
          pendingApproval: toPublicPendingApproval(pendingApproval),
          placeOrderEnabled: canAttemptPlaceOrder,
        });

        const timeoutSignal = AbortSignal.timeout(cfg.timeoutMs);
        const combinedSignal = abortSignal
          ? AbortSignal.any([timeoutSignal, abortSignal])
          : timeoutSignal;

        const providerOptions = buildGeminiProviderOptions(deps.thinkingLevel ?? "minimal");
        systemPromptBytes = Buffer.byteLength(TWIGGY_GENIE_SYSTEM_PROMPT, "utf8");
        dynamicContextBytes = Buffer.byteLength(dynamicContext, "utf8");
        toolSchemaBytes = Buffer.byteLength(
          JSON.stringify(
            mcpSession.tools
              .filter((t) => t.name !== "place_order" || canAttemptPlaceOrder)
              .map((t) => ({
                name: t.name,
                description: t.description,
                inputSchema:
                  t.name === "place_order" ? { type: "object", properties: {} } : t.inputSchema,
              })),
          ),
          "utf8",
        );
        providerPrepMs = roundMs(tPrepStart);
        let lastStepStart = performance.now();
        let accumulatedText = "";
        let textDeltaCount = 0;
        let finishReason: string | null = null;
        let rawFinishReason: string | null = null;
        let sawAbort = false;
        const unhandledParts = new Set<string>();
        const KNOWN_STREAM_PART_TYPES = new Set([
          "start",
          "start-step",
          "finish-step",
          "finish",
          "text-start",
          "text-delta",
          "text-end",
          "reasoning-start",
          "reasoning-delta",
          "reasoning-end",
          "tool-call",
          "tool-input-start",
          "tool-input-delta",
          "tool-input-end",
          "tool-result",
          "tool-error",
          "error",
          "abort",
        ]);
        let stoppedResultFirst = false;

        const shouldStopResultFirst = () => {
          if (
            searchedThisTurn &&
            turnRecommendations.length > 0 &&
            !mutatedThisTurn &&
            !approvalRequiredThisTurn &&
            !orderCreatedThisTurn &&
            modelToolsCalledThisTurn.length === 1 &&
            modelToolsCalledThisTurn[0] === "search_restaurants" &&
            !isVagueRequest(message) &&
            isSimpleSearchRequest(message)
          ) {
            stoppedResultFirst = true;
            return true;
          }
          return false;
        };

        const buildStreamDiagnostics = (
          stepCount: number,
        ): AgentChatResponse["streamDiagnostics"] => ({
          finishReason,
          rawFinishReason,
          modelStepCount: stepCount,
          modelGenerationCount: stepCount,
          toolCallCount: totalToolCalls,
          toolNames: [...toolsCalledThisTurn],
          toolValidationFailures,
          toolExecutionFailures,
          textDeltaCount,
          accumulatedTextLength: accumulatedText.length,
          currentTurnRecommendationCount: turnRecommendations.length,
          maxOutputTokens: cfg.maxOutputTokens,
          aborted: sawAbort || Boolean(abortSignal?.aborted),
          timedOut: timeoutSignal.aborted,
          unhandledStreamPartTypes: [...unhandledParts].slice(0, 10),
        });

        // Check process-local Gemini daily quota cooldown BEFORE calling streamText.
        // All deterministic fast paths and high-confidence searches above remain active.
        const activeQuotaCooldown = quotaGuard.getActiveCooldown();
        if (activeQuotaCooldown) {
          const retryLabel =
            activeQuotaCooldown.retryAfterSeconds >= 120
              ? `~${Math.ceil(activeQuotaCooldown.retryAfterSeconds / 60)} min`
              : `~${activeQuotaCooldown.retryAfterSeconds}s`;
          const msg = isHinglish(message)
            ? `AI assistant ka free-tier daily quota abhi temporarily exhausted hai (cooldown ${retryLabel}). Aap abhi bhi specific cuisine/diet/budget searches (jaise "spicy veg under 300"), "view cart", "preview my order", aur "track my order" use kar sakte hain.`
            : `The AI assistant's free-tier daily quota is temporarily exhausted (cooling down for ${retryLabel}). You can still run supported searches (for example "spicy veg under 300" or "vegetarian dinner without dairy under 350"), view your cart, preview/confirm your order, and track your order.`;
          emitStream("error", {
            code: "QUOTA_EXHAUSTED",
            message: msg,
          });
          return await finishTurn({
            assistantText: msg,
            status: "rate_limited",
            usage: {
              ...normalizeAgentUsage({
                modelId: deps.modelId,
                toolCallCount: totalToolCalls,
                modelStepCount: 0,
              }),
              fallbackUsed: true,
              responseSource: "recovery_fallback",
              routingDecision: "llm",
            },
            errorDiagnostic: {
              code: "QUOTA_EXHAUSTED",
              category: "quota_cooldown",
              httpStatus: 429,
              sdkErrorClass: null,
              retryAfterSeconds: activeQuotaCooldown.retryAfterSeconds,
              abortSource: "none",
              failedStep: null,
              elapsedMs: 0,
              finishReason: null,
              sanitizedDetail: "Skipped provider call during active daily quota cooldown.",
            },
          });
        }

        emitStream("agent_status", { status: "thinking" });

        try {
          const streamResult = streamText({
            model: deps.getModel(),
            system: `${TWIGGY_GENIE_SYSTEM_PROMPT}\n\n${dynamicContext}`,
            messages: [...conv.recentMessages, { role: "user", content: message }],
            tools: toolSet,
            providerOptions,
            stopWhen: [isStepCount(cfg.maxSteps), shouldStopResultFirst],
            maxOutputTokens: cfg.maxOutputTokens,
            maxRetries: 0,
            abortSignal: combinedSignal,
            onError: ({ error }) => {
              const streamErr = classifyProviderError(error, deps.modelId, {
                elapsedMs: roundMs(lastStepStart),
                failedStep: modelStepIndex + 1,
                abortSource: abortSignal?.aborted
                  ? "client_abort"
                  : timeoutSignal.aborted
                    ? "timeout"
                    : "none",
              });
              logger?.warn(
                {
                  diagnostic: streamErr.diagnostic,
                  modelId: deps.modelId,
                  turnId,
                },
                "LLM stream error",
              );
            },
            onStepFinish: () => {
              const nowMono = performance.now();
              modelStepDurationsMs.push(roundMs(lastStepStart, nowMono));
              modelStepIndex += 1;
              lastStepStart = nowMono;
            },
          });

          for await (const part of streamResult.fullStream) {
            const pType = (part as { type: string }).type;
            if (!KNOWN_STREAM_PART_TYPES.has(pType)) {
              unhandledParts.add(pType);
            }
            if (pType === "error") {
              throw (part as { error: unknown }).error;
            }
            if (pType === "tool-error") {
              toolValidationFailures += 1;
            }
            if (pType === "abort") {
              sawAbort = true;
              break;
            }
            if (timeoutSignal.aborted || abortSignal?.aborted) {
              sawAbort = true;
              break;
            }
            if (pType === "finish-step" || pType === "finish") {
              const fr = (part as { finishReason?: unknown }).finishReason;
              if (typeof fr === "string") {
                finishReason = fr;
              } else if (fr && typeof fr === "object") {
                const frObj = fr as { unified?: string; raw?: string };
                if (typeof frObj.unified === "string") finishReason = frObj.unified;
                if (typeof frObj.raw === "string") rawFinishReason = frObj.raw;
              }
              const rfr = (part as { rawFinishReason?: unknown }).rawFinishReason;
              if (typeof rfr === "string") rawFinishReason = rfr;
            }
            if (pType === "text-delta") {
              if (turnFinalized || sawAbort || timeoutSignal.aborted || abortSignal?.aborted) {
                break;
              }
              const delta =
                (part as { text?: string; delta?: string }).text ??
                (part as { delta?: string }).delta ??
                "";
              if (delta.length > 0) {
                if (ttftMs === null) {
                  ttftMs = roundMs(startMono);
                }
                textDeltaCount += 1;
                accumulatedText += delta;
                emitStream("text_delta", { delta });
              }
            }
          }

          // AI SDK v7 `fullStream` emits `{ type: "abort" }` instead of throwing on
          // `AbortSignal.timeout()` / client disconnects. Throw into the unified catch
          // handler so timeout/abort classification, diagnostics, and safe recovery run.
          if (sawAbort || timeoutSignal.aborted || abortSignal?.aborted) {
            const isClientAbort = Boolean(abortSignal?.aborted);
            const abortErr = new Error(
              isClientAbort
                ? "The AI request was aborted before completion."
                : "The AI assistant timed out waiting for the model provider.",
            );
            abortErr.name = isClientAbort ? "AbortError" : "TimeoutError";
            throw abortErr;
          }

          const finalUsage = await Promise.resolve(streamResult.totalUsage).catch(() => undefined);
          const steps = await Promise.resolve(streamResult.steps).catch(() => []);
          const effectiveStepCount = steps.length || modelStepIndex;
          quotaGuard.clear();

          // If Gemini emitted empty output with 0 tool calls and the request can be
          // safely represented (continuation or high-confidence search), recover via MCP!
          let recoveredEmptyViaSearch = false;
          if (
            accumulatedText.trim().length === 0 &&
            !searchExecutedThisTurn &&
            !mutatedThisTurn &&
            !pendingApproval &&
            ((isContinuation && hasAnySearchPreference(activeSearchPreferences)) ||
              (highConfidenceAssessment.highConfidence &&
                hasAnySearchPreference(highConfidenceSearchPrefs)))
          ) {
            const recoveryPrefs =
              highConfidenceAssessment.highConfidence &&
              hasAnySearchPreference(highConfidenceSearchPrefs)
                ? highConfidenceSearchPrefs
                : activeSearchPreferences;
            const outcome = await executeDeterministicSearchViaMcp(recoveryPrefs, {
              handleShowMore: isShowMore,
              traceLabel: "Searching with your saved preferences",
            });
            recoveredEmptyViaSearch = outcome.executed && !outcome.failed;
          }

          const usedGroundedResultFirst =
            stoppedResultFirst &&
            accumulatedText.trim().length === 0 &&
            turnRecommendations.length > 0;

          let assistantText = accumulatedText.trim();
          let status: AgentChatResponse["status"];
          let responseSource: NonNullable<AgentChatResponse["usage"]["responseSource"]> = "llm";
          let routingDecision: AgentRoutingDecision = "llm";
          let fallbackUsed = false;

          if (usedGroundedResultFirst) {
            assistantText = buildGroundedSearchFallback(turnRecommendations);
            if (ttftMs === null) ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: assistantText });
            status = "completed";
            responseSource = "grounded_search";
            routingDecision = "llm";
          } else if (assistantText.length === 0) {
            // Outcome-aware empty-output handling (NEVER returns generic "Done!")
            const resolved = buildOutcomeAwareEmptyFallback({
              orderCreatedThisTurn,
              approvalRequiredThisTurn,
              pendingApproval,
              cartMutatedThisTurn,
              cartState,
              lastOrderId: nextLastOrderId,
              searchedThisTurn,
              searchExecutedThisTurn,
              searchZeroMatchesThisTurn,
              searchAlternativesCount: searchAlternativesCountThisTurn,
              turnRecommendations,
              activeSearchPreferences,
              profileCity: profile.city,
              isHinglishMessage: isHinglish(message),
            });
            assistantText = resolved.message;
            status = resolved.status;
            responseSource = resolved.responseSource;
            routingDecision = recoveredEmptyViaSearch ? "empty_output_recovery" : "llm";
            fallbackUsed = resolved.fallbackUsed;
            if (ttftMs === null) ttftMs = roundMs(startMono);
            emitStream("text_delta", { delta: assistantText });
          } else if (orderCreatedThisTurn) {
            status = "order_created";
          } else if (approvalRequiredThisTurn) {
            status = "approval_required";
          } else if (cartMutatedThisTurn) {
            status = "cart_updated";
          } else if (searchExecutedThisTurn && searchZeroMatchesThisTurn) {
            status = "no_matches";
          } else if (
            totalToolCalls === 0 &&
            !pendingApproval &&
            !orderCreatedThisTurn &&
            assistantText.includes("?")
          ) {
            status = "clarification_needed";
          } else {
            status = "completed";
          }

          if (status === "clarification_needed" || status === "no_matches") {
            nextApprovalState = "AWAITING_CLARIFICATION";
          } else if (
            (status === "completed" || status === "cart_updated") &&
            !pendingApproval &&
            !orderCreatedThisTurn
          ) {
            nextApprovalState = "IDLE";
          }

          const streamDiagnostics = buildStreamDiagnostics(effectiveStepCount);

          return await finishTurn({
            assistantText,
            status,
            usage: {
              ...normalizeAgentUsage({
                modelId: deps.modelId,
                usage: finalUsage,
                toolCallCount: totalToolCalls,
                modelStepCount: effectiveStepCount,
              }),
              fallbackUsed,
              responseSource,
              routingDecision,
            },
            streamDiagnostics,
          });
        } catch (providerErr) {
          const stepElapsed = roundMs(lastStepStart);
          const abortSource = abortSignal?.aborted
            ? "client_abort"
            : timeoutSignal.aborted
              ? "timeout"
              : "none";

          const classified = classifyProviderError(providerErr, deps.modelId, {
            elapsedMs: stepElapsed,
            failedStep: modelStepIndex + 1,
            abortSource,
          });
          quotaGuard.recordError(classified);
          const streamDiagnostics = buildStreamDiagnostics(modelStepIndex);

          if (mutatedThisTurn) {
            const recoveryMsg = orderCreatedThisTurn
              ? "Your order was placed successfully, though I hit a temporary issue formatting the final reply. Please check your order status."
              : approvalRequiredThisTurn && pendingApproval
                ? `Your order preview is ready (total ₹${pendingApproval.totalInr}) and awaits your explicit confirmation. I hit a temporary issue formatting the reply.`
                : "Your cart or order state was updated, though I hit a temporary issue finishing my response. Please view your cart to verify.";

            emitStream("text_delta", { delta: recoveryMsg });
            return await finishTurn({
              assistantText: recoveryMsg,
              status: "recovered_after_model_error",
              usage: {
                ...normalizeAgentUsage({
                  modelId: deps.modelId,
                  toolCallCount: totalToolCalls,
                  modelStepCount: modelStepIndex,
                }),
                fallbackUsed: true,
                responseSource: "recovery_fallback",
                routingDecision: "timeout_recovery",
              },
              errorDiagnostic: classified.diagnostic,
              streamDiagnostics,
            });
          }

          if (searchedThisTurn && turnRecommendations.length > 0) {
            const groundedSummary = buildGroundedSearchFallback(turnRecommendations);
            emitStream("text_delta", { delta: groundedSummary });
            return await finishTurn({
              assistantText: groundedSummary,
              status: "recovered_with_results",
              usage: {
                ...normalizeAgentUsage({
                  modelId: deps.modelId,
                  toolCallCount: totalToolCalls,
                  modelStepCount: modelStepIndex,
                }),
                fallbackUsed: true,
                responseSource: "timeout_fallback",
                routingDecision: "timeout_recovery",
              },
              errorDiagnostic: classified.diagnostic,
              streamDiagnostics,
            });
          }

          // Safe timeout/provider-failure search recovery ONLY when the request is
          // completely represented (high-confidence search or continuation with active
          // preferences), NO search/mutation ran yet, NO approval is pending, and the
          // client did NOT disconnect. Never executes cart/order/cancel mutations!
          const canSafelyRecoverSearch =
            abortSource !== "client_abort" &&
            !searchExecutedThisTurn &&
            !mutatedThisTurn &&
            !pendingApproval &&
            mcpSession !== null &&
            ((isContinuation && hasAnySearchPreference(activeSearchPreferences)) ||
              (highConfidenceAssessment.highConfidence &&
                hasAnySearchPreference(highConfidenceSearchPrefs)));

          if (canSafelyRecoverSearch) {
            const recoveryPrefs =
              highConfidenceAssessment.highConfidence &&
              hasAnySearchPreference(highConfidenceSearchPrefs)
                ? highConfidenceSearchPrefs
                : activeSearchPreferences;
            const outcome = await executeDeterministicSearchViaMcp(recoveryPrefs, {
              handleShowMore: isShowMore,
              traceLabel: "Recovering matching options after provider timeout",
            });
            if (outcome.executed && !outcome.failed) {
              if (outcome.foundMatches) {
                const groundedSummary = buildGroundedSearchFallback(outcome.recommendations);
                if (ttftMs === null) ttftMs = roundMs(startMono);
                emitStream("text_delta", { delta: groundedSummary });
                return await finishTurn({
                  assistantText: groundedSummary,
                  status: "recovered_with_results",
                  usage: {
                    ...normalizeAgentUsage({
                      modelId: deps.modelId,
                      toolCallCount: totalToolCalls,
                      modelStepCount: modelStepIndex,
                    }),
                    fallbackUsed: true,
                    responseSource: "timeout_fallback",
                    routingDecision: "timeout_recovery",
                  },
                  errorDiagnostic: classified.diagnostic,
                  streamDiagnostics: buildStreamDiagnostics(modelStepIndex),
                });
              }
              const resolved = buildOutcomeAwareEmptyFallback({
                orderCreatedThisTurn: false,
                approvalRequiredThisTurn: false,
                pendingApproval: null,
                cartMutatedThisTurn: false,
                cartState,
                lastOrderId: nextLastOrderId,
                searchedThisTurn: false,
                searchExecutedThisTurn: true,
                searchZeroMatchesThisTurn: true,
                searchAlternativesCount: searchAlternativesCountThisTurn,
                turnRecommendations: [],
                activeSearchPreferences,
                profileCity: profile.city,
                isHinglishMessage: isHinglish(message),
              });
              if (ttftMs === null) ttftMs = roundMs(startMono);
              emitStream("text_delta", { delta: resolved.message });
              return await finishTurn({
                assistantText: resolved.message,
                status: resolved.status,
                usage: {
                  ...normalizeAgentUsage({
                    modelId: deps.modelId,
                    toolCallCount: totalToolCalls,
                    modelStepCount: modelStepIndex,
                  }),
                  fallbackUsed: true,
                  responseSource: "timeout_fallback",
                  routingDecision: "timeout_recovery",
                },
                errorDiagnostic: classified.diagnostic,
                streamDiagnostics: buildStreamDiagnostics(modelStepIndex),
              });
            }
          }

          const isRate =
            classified.code === "RATE_LIMITED" || classified.code === "QUOTA_EXHAUSTED";
          emitStream("error", {
            code: classified.code,
            message: classified.message,
          });

          return await finishTurn({
            assistantText: classified.message,
            status: isRate ? "rate_limited" : "provider_unavailable",
            usage: {
              ...normalizeAgentUsage({
                modelId: deps.modelId,
                toolCallCount: totalToolCalls,
                modelStepCount: modelStepIndex,
              }),
              routingDecision: "llm",
            },
            errorDiagnostic: classified.diagnostic,
            streamDiagnostics,
            persist: abortSource !== "client_abort",
          });
        }
      } finally {
        await mcpSession?.close().catch(() => {});
        internalCred.revoke();
        if (lease) {
          await deps.conversationRepo.releaseTurnLease(lease).catch(() => {});
          lease = null;
        }
      }
    },
  };
}

function buildOutcomeAwareEmptyFallback(params: {
  orderCreatedThisTurn: boolean;
  approvalRequiredThisTurn: boolean;
  pendingApproval: StoredPendingApproval | null;
  cartMutatedThisTurn: boolean;
  cartState: Record<string, unknown> | null;
  lastOrderId: string | null;
  searchedThisTurn: boolean;
  searchExecutedThisTurn: boolean;
  searchZeroMatchesThisTurn: boolean;
  searchAlternativesCount: number;
  turnRecommendations: AgentRecommendation[];
  activeSearchPreferences: ActiveSearchPreferences;
  profileCity: string;
  isHinglishMessage: boolean;
}): {
  message: string;
  status: AgentChatResponse["status"];
  responseSource: NonNullable<AgentChatResponse["usage"]["responseSource"]>;
  fallbackUsed: boolean;
} {
  // Case E: Successful order placement
  if (params.orderCreatedThisTurn) {
    return {
      message: params.lastOrderId
        ? `Your order has been placed successfully (ID: ${params.lastOrderId}). You can track its progress from Order history.`
        : "Your order has been placed successfully.",
      status: "order_created",
      responseSource: "empty_model_recovery",
      fallbackUsed: true,
    };
  }

  // Approval preview prepared
  if (params.approvalRequiredThisTurn && params.pendingApproval) {
    return {
      message: `Please review your order preview (total ₹${params.pendingApproval.totalInr}) and reply "confirm" to place it.`,
      status: "approval_required",
      responseSource: "empty_model_recovery",
      fallbackUsed: true,
    };
  }

  // Case D: Successful cart mutation
  if (params.cartMutatedThisTurn) {
    const itemCount =
      typeof params.cartState?.itemCount === "number" ? params.cartState.itemCount : 0;
    const totalInr = typeof params.cartState?.totalInr === "number" ? params.cartState.totalInr : 0;
    return {
      message:
        itemCount === 0
          ? "Your cart is now empty."
          : `Your cart is updated (${itemCount} item${itemCount === 1 ? "" : "s"}, total ₹${totalInr}).`,
      status: "cart_updated",
      responseSource: "empty_model_recovery",
      fallbackUsed: true,
    };
  }

  // Case A: Successful search with fresh valid recommendations
  if (params.searchedThisTurn && params.turnRecommendations.length > 0) {
    return {
      message: buildGroundedSearchFallback(params.turnRecommendations),
      status: "completed",
      responseSource: "empty_model_recovery",
      fallbackUsed: true,
    };
  }

  // Case B: Search executed with zero strict matches
  if (params.searchExecutedThisTurn && params.searchZeroMatchesThisTurn) {
    const prefsText = formatSearchPreferencesSummary(params.activeSearchPreferences);
    const altNote =
      params.searchAlternativesCount > 0
        ? ` I found ${params.searchAlternativesCount} safer nearby alternative${params.searchAlternativesCount === 1 ? "" : "s"} with relaxed filters.`
        : "";
    return {
      message: params.isHinglishMessage
        ? `${params.profileCity} mein${prefsText ? ` (${prefsText})` : ""} koi exact match nahi mila.${altNote} Kya koi non-safety filter (jaise spice ya cuisine) relax karoon?`
        : `I couldn't find exact matches in ${params.profileCity}${prefsText ? ` for ${prefsText}` : ""}.${altNote} Would you like me to relax a non-safety filter like spice level, cuisine, or delivery time?`,
      status: "no_matches",
      responseSource: "empty_model_recovery",
      fallbackUsed: true,
    };
  }

  // Case C: Empty model response with NO useful tool execution — NEVER claim completion!
  const prefsText = formatSearchPreferencesSummary(params.activeSearchPreferences);
  if (prefsText) {
    return {
      message: params.isHinglishMessage
        ? `Samajh gaya — aap ${prefsText} dekhna chahte hain. Reply mein "show me food" bol dein ya budget/dish batayein taaki main options dikha sakoon.`
        : `I caught your preference for ${prefsText}, but couldn't pull options in this response. Reply "show me food" and I'll search right away, or tell me your preferred budget or dish.`,
      status: "clarification_needed",
      responseSource: "empty_model_recovery",
      fallbackUsed: true,
    };
  }

  return {
    message: params.isHinglishMessage
      ? "Main is baar options generate nahi kar paaya. Kripya thoda specific batayein (jaise cuisine, spice level, ya budget) aur main phir se search karunga."
      : "I couldn't generate a complete response for that request. Please try again or share a cuisine, spice level, or budget so I can search for you.",
    status: "empty_response",
    responseSource: "empty_model_recovery",
    fallbackUsed: true,
  };
}
