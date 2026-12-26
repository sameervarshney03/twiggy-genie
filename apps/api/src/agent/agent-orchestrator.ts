import crypto from "node:crypto";
import { type ApprovalState, type McpToolName, type SseEventEnvelope } from "@twiggy/shared";
import { isStepCount, jsonSchema, streamText, tool, type LanguageModel, type ToolSet } from "ai";
import { type ProfileService } from "../auth/profile-service.js";
import { HttpError } from "../middleware/error-handler.js";
import {
  DEFAULT_AGENT_CONFIG,
  type AgentChatResponse,
  type AgentConfig,
  type AgentRecommendation,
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
  normalizeAgentUsage,
  type GeminiThinkingLevel,
} from "./provider.js";

export interface AgentOrchestratorDeps {
  getModel: () => LanguageModel;
  modelId: string;
  thinkingLevel?: GeminiThinkingLevel;
  mcpUrl: string;
  internalMcpAuth: InternalMcpAuthService;
  profileService: ProfileService;
  conversationRepo: ConversationRepository;
  mcpClientFactory?: McpClientFactory;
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

function extractRecommendations(
  toolName: McpToolName,
  structured: Record<string, unknown> | null,
): AgentRecommendation[] {
  if (!structured) return [];
  const recs: AgentRecommendation[] = [];

  if (toolName === "search_restaurants" && Array.isArray(structured.results)) {
    for (const r of structured.results.slice(0, 5)) {
      const rest = r as Record<string, unknown>;
      const dishes = Array.isArray(rest.sampleMatchingDishes)
        ? (rest.sampleMatchingDishes as Array<Record<string, unknown>>)
        : [];
      const topDish = dishes[0];
      recs.push({
        restaurantId: String(rest.id ?? ""),
        restaurantName: String(rest.name ?? ""),
        dishId: topDish ? String(topDish.id ?? "") : undefined,
        dishName: topDish ? String(topDish.name ?? "") : undefined,
        priceInr: typeof topDish?.priceInr === "number" ? topDish.priceInr : undefined,
        etaMinutes:
          typeof (topDish?.eta as { etaMinutes?: number } | undefined)?.etaMinutes === "number"
            ? (topDish?.eta as { etaMinutes: number }).etaMinutes
            : undefined,
        spiceLevel: typeof topDish?.spiceLevel === "number" ? topDish.spiceLevel : undefined,
        vegType: typeof topDish?.vegType === "string" ? topDish.vegType : undefined,
      });
    }
  } else if (toolName === "get_menu" && Array.isArray(structured.items)) {
    const rest = (structured.restaurant ?? {}) as Record<string, unknown>;
    for (const d of structured.items.slice(0, 5)) {
      const dish = d as Record<string, unknown>;
      if (dish.orderable === false) continue;
      recs.push({
        restaurantId: String(rest.id ?? ""),
        restaurantName: String(rest.name ?? ""),
        dishId: String(dish.id ?? ""),
        dishName: String(dish.name ?? ""),
        priceInr: typeof dish.priceInr === "number" ? dish.priceInr : undefined,
        etaMinutes:
          typeof (dish.eta as { etaMinutes?: number } | undefined)?.etaMinutes === "number"
            ? (dish.eta as { etaMinutes: number }).etaMinutes
            : undefined,
        spiceLevel: typeof dish.spiceLevel === "number" ? dish.spiceLevel : undefined,
        vegType: typeof dish.vegType === "string" ? dish.vegType : undefined,
      });
    }
  }

  return recs;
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
      let cleanupMs = 0;
      let ttfeMs: number | undefined;
      let ttftMs: number | null = null;
      let eventSeq = 0;
      let modelStepIndex = 0;
      let lease: TurnLease | null = null;

      const emitStream = (event: SseEventEnvelope["event"], payload: Record<string, unknown>) => {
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
      let mutatedThisTurn = false;
      let orderCreatedThisTurn = false;
      let approvalRequiredThisTurn = false;
      let placeOrderAlreadyAttempted = false;
      let cartState: Record<string, unknown> | null = null;
      let recommendations: AgentRecommendation[] = [...conv.lastRecommendations];
      let pendingApproval: StoredPendingApproval | null = conv.pendingApproval;
      let nextApprovalState: ApprovalState = conv.approvalState;
      let nextLastOrderId: string | null = conv.lastOrderId;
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
        persist?: boolean;
      }): Promise<AgentChatResponse> => {
        const tClean = performance.now();
        await mcpSession?.close().catch(() => {});
        internalCred.revoke();
        mcpSession = null;
        cleanupMs = roundMs(tClean);

        const publicApproval = toPublicPendingApproval(pendingApproval);
        const timings = buildTimings();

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
            },
            nextApprovalState,
            nextPendingApproval: pendingApproval,
            nextRecommendations: recommendations,
            nextLastOrderId,
            turnNumber: currentTurnNumber,
          });
          lease = null;
        }

        emitStream("usage", params.usage as unknown as Record<string, unknown>);
        emitTrace("response_completed", `Turn finished (${params.status})`, {
          status:
            params.status === "rate_limited" || params.status === "provider_unavailable"
              ? "failed"
              : "info",
        });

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

        const zeroUsage = (toolCalls: number) =>
          normalizeAgentUsage({
            modelId: "deterministic-fast-path",
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            toolCallCount: toolCalls,
            modelStepCount: 0,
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
            usage: zeroUsage(0),
          });
        }

        // Standard LLM orchestration path (uses real AI SDK `streamText()`!)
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
                  recommendations = extractRecommendations(toolName, result.structuredContent);
                  emitStream("recommendations", { recommendations });
                } else if (toolName === "add_to_cart" || toolName === "view_cart") {
                  cartState = result.structuredContent;
                  if (toolName === "add_to_cart") {
                    mutatedThisTurn = true;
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
        let lastStepStart = performance.now();
        let accumulatedText = "";

        emitStream("agent_status", { status: "thinking" });

        try {
          const streamResult = streamText({
            model: deps.getModel(),
            system: `${TWIGGY_GENIE_SYSTEM_PROMPT}\n\n${dynamicContext}`,
            messages: [...conv.recentMessages, { role: "user", content: message }],
            tools: toolSet,
            providerOptions,
            stopWhen: isStepCount(cfg.maxSteps),
            maxOutputTokens: cfg.maxOutputTokens,
            maxRetries: 0,
            abortSignal: combinedSignal,
            onStepFinish: () => {
              const nowMono = performance.now();
              modelStepDurationsMs.push(roundMs(lastStepStart, nowMono));
              modelStepIndex += 1;
              lastStepStart = nowMono;
            },
          });

          for await (const part of streamResult.fullStream) {
            if (part.type === "error") {
              throw (part as { error: unknown }).error;
            }
            if (part.type === "text-delta") {
              const delta =
                (part as { text?: string; delta?: string }).text ??
                (part as { delta?: string }).delta ??
                "";
              if (delta.length > 0) {
                if (ttftMs === null) {
                  ttftMs = roundMs(startMono);
                }
                accumulatedText += delta;
                emitStream("text_delta", { delta });
              }
            }
          }

          const finalUsage = await Promise.resolve(streamResult.totalUsage).catch(() => undefined);
          const steps = await Promise.resolve(streamResult.steps).catch(() => []);

          const assistantText =
            accumulatedText.trim() ||
            fallbackSummaryText({
              approvalRequiredThisTurn,
              orderCreatedThisTurn,
              pendingApproval,
            });

          const status: AgentChatResponse["status"] = approvalRequiredThisTurn
            ? "approval_required"
            : assistantText.includes("?") && totalToolCalls === 0
              ? "clarification_needed"
              : "completed";

          if (status === "clarification_needed") {
            nextApprovalState = "AWAITING_CLARIFICATION";
          } else if (status === "completed" && !pendingApproval && !orderCreatedThisTurn) {
            nextApprovalState = "IDLE";
          }

          return await finishTurn({
            assistantText,
            status,
            usage: normalizeAgentUsage({
              modelId: deps.modelId,
              usage: finalUsage,
              toolCallCount: totalToolCalls,
              modelStepCount: steps.length || modelStepIndex,
            }),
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
              usage: normalizeAgentUsage({
                modelId: deps.modelId,
                toolCallCount: totalToolCalls,
                modelStepCount: modelStepIndex,
              }),
              errorDiagnostic: classified.diagnostic,
            });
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
            usage: normalizeAgentUsage({
              modelId: deps.modelId,
              toolCallCount: totalToolCalls,
              modelStepCount: modelStepIndex,
            }),
            errorDiagnostic: classified.diagnostic,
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

function fallbackSummaryText(params: {
  approvalRequiredThisTurn: boolean;
  orderCreatedThisTurn: boolean;
  pendingApproval: StoredPendingApproval | null;
}): string {
  if (params.orderCreatedThisTurn) {
    return "Your order has been placed successfully.";
  }
  if (params.approvalRequiredThisTurn && params.pendingApproval) {
    return `Please review and reply "confirm" to approve this order (round ${params.pendingApproval.round}, total ₹${params.pendingApproval.totalInr}).`;
  }
  return "Done! Let me know what you'd like to do next.";
}
