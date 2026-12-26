import {
  generateText,
  isStepCount,
  jsonSchema,
  tool,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";
import { type McpToolName } from "@twiggy/shared";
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
  hasAutoConfirmBypassAttempt,
  hasCancelOrderIntent,
  hasClearCartIntent,
  isExplicitApprovalMessage,
} from "./approval-gate.js";
import { type ConversationStore } from "./conversation-store.js";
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
  conversationStore: ConversationStore;
  mcpClientFactory?: McpClientFactory;
  config?: Partial<AgentConfig>;
  now?: () => Date;
}

export interface AgentOrchestrator {
  chat(params: {
    userId: string;
    message: string;
    conversationId?: string;
  }): Promise<AgentChatResponse>;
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

function summarizeToolSuccess(
  toolName: McpToolName,
  structured: Record<string, unknown> | null,
): string {
  if (!structured) return `${toolName} completed.`;
  switch (toolName) {
    case "search_restaurants": {
      const total = (structured.pagination as { total?: number } | undefined)?.total ?? 0;
      return `Found ${total} matching restaurant(s).`;
    }
    case "get_menu": {
      const rest = structured.restaurant as
        { name?: string; orderableItemCount?: number } | undefined;
      return `Loaded menu for ${rest?.name ?? "restaurant"} (${rest?.orderableItemCount ?? 0} orderable).`;
    }
    case "add_to_cart": {
      const count = typeof structured.itemCount === "number" ? structured.itemCount : 0;
      const total = typeof structured.totalInr === "number" ? structured.totalInr : 0;
      return count === 0
        ? "Cart is now empty."
        : `Cart updated: ${count} item(s), total INR ${total}.`;
    }
    case "view_cart": {
      const count = typeof structured.itemCount === "number" ? structured.itemCount : 0;
      const total = typeof structured.totalInr === "number" ? structured.totalInr : 0;
      return count === 0 ? "Cart is empty." : `Cart has ${count} item(s), total INR ${total}.`;
    }
    case "preview_order": {
      const total = typeof structured.totalInr === "number" ? structured.totalInr : 0;
      return `Order preview ready (total INR ${total}); awaiting explicit user approval.`;
    }
    case "place_order": {
      if (structured.status === "ADDITIONAL_CONFIRMATION_REQUIRED") {
        return `Additional approval required (round 2, total INR ${structured.totalInr ?? "?"}).`;
      }
      return `Order created (total INR ${structured.totalInr ?? "?"}).`;
    }
    case "track_order":
      return `Order status: ${String(structured.status ?? "unknown")}.`;
    case "cancel_order":
      return `Order status after cancel: ${String(structured.status ?? "unknown")}.`;
  }
}

/**
 * Orchestrates Gemini with the real authenticated `/mcp` server through a
 * controlled, bounded, approval-gated agent loop.
 */
export function createAgentOrchestrator(deps: AgentOrchestratorDeps): AgentOrchestrator {
  const cfg: AgentConfig = {
    ...DEFAULT_AGENT_CONFIG,
    ...deps.config,
  };
  const mcpClientFactory = deps.mcpClientFactory ?? createSdkMcpClientSession;
  const now = deps.now ?? (() => new Date());

  return {
    async chat({ userId, message, conversationId }): Promise<AgentChatResponse> {
      const startMono = performance.now();
      const roundMs = (t0: number, t1 = performance.now()) => Math.max(0, Math.round(t1 - t0));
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
      let modelStepIndex = 0;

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
      });

      const emit = (
        event: AgentTraceEventType,
        summary: string,
        extra?: { tool?: string; status?: AgentToolTraceItem["status"]; durationMs?: number },
      ) => {
        trace.push({
          event,
          summary,
          tool: extra?.tool,
          status: extra?.status,
          durationMs: extra?.durationMs,
          timestamp: now().toISOString(),
        });
      };

      // 1. Validate profile completeness & fetch minimal context (never leaks address/secrets)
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

      // 2. Load/create owned conversation & bump turn number
      const tConv = performance.now();
      const conv = deps.conversationStore.getOrCreate(userId, conversationId);
      conv.turnNumber += 1;
      const currentTurnNumber = conv.turnNumber;
      conversationLoadMs = roundMs(tConv);

      // 3. Mint short-lived, user-bound internal MCP bearer credential with safety margin
      //    above request timeout (always revoked immediately in finally).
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
      let recommendations: AgentRecommendation[] = [];
      let pendingApproval: StoredPendingApproval | null = conv.pendingApproval;
      const seenCallSignatures = new Map<string, { result: string; isError: boolean }>();

      // Sequential mutex for state-changing tools so parallel calls never race cart/confirmations.
      let mutationQueue: Promise<unknown> = Promise.resolve();
      const runSequentially = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = mutationQueue.then(fn, fn);
        mutationQueue = next.catch(() => {});
        return next;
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

        // Read live cart snapshot cleanly through MCP view_cart (never direct DB!)
        const tCart = performance.now();
        const initialCart = await mcpSession.callTool("view_cart", {});
        initialCartFetchMs = roundMs(tCart);
        if (!initialCart.isError && initialCart.structuredContent) {
          cartState = initialCart.structuredContent;
        }

        // If cartVersion drifted since preview, clear stale pending approval immediately.
        const currentCartVersion =
          typeof cartState?.cartVersion === "number" ? cartState.cartVersion : null;
        if (
          pendingApproval &&
          currentCartVersion !== null &&
          pendingApproval.cartVersion !== currentCartVersion
        ) {
          pendingApproval = null;
          deps.conversationStore.setPendingApproval(userId, conv.id, null);
        }

        // Deterministic approval gate: place_order is exposed ONLY if:
        //  (a) a valid unexpired pending approval exists from a PRIOR turn, AND
        //  (b) latest raw user message is an unambiguous standalone affirmative approval.
        const canAttemptPlaceOrder =
          pendingApproval !== null &&
          pendingApproval.previewTurnNumber < currentTurnNumber &&
          Date.parse(pendingApproval.expiresAt) > now().getTime() &&
          !hasAutoConfirmBypassAttempt(message) &&
          isExplicitApprovalMessage(message);

        const allowCancelOrder = hasCancelOrderIntent(message);
        const allowClearCart = hasClearCartIntent(message);

        // Build AI SDK ToolSet directly from MCP `tools/list` schemas.
        const toolSet: ToolSet = {};

        for (const discovered of mcpSession.tools) {
          if (discovered.name === "place_order" && !canAttemptPlaceOrder) {
            // Do NOT expose unrestricted place_order to the model on non-approval turns.
            continue;
          }

          const toolName = discovered.name;
          const description =
            toolName === "place_order"
              ? `${discovered.description} (Server supplies the bound confirmation_id automatically for the pending preview.)`
              : discovered.description;

          const exposedSchema =
            toolName === "place_order"
              ? { type: "object", properties: {} }
              : discovered.inputSchema;

          toolSet[toolName] = tool({
            description,
            inputSchema: jsonSchema<Record<string, unknown>>(exposedSchema),
            execute: async (rawArgs) => {
              const execSingle = async (): Promise<string> => {
                // Hard tool execution cap per turn
                if (totalToolCalls >= cfg.maxToolCalls) {
                  emit("tool_failed", `Tool limit (${cfg.maxToolCalls}) reached for this turn.`, {
                    tool: toolName,
                    status: "failed",
                  });
                  return JSON.stringify({
                    error: {
                      code: "TOOL_LIMIT_EXCEEDED",
                      message: `Maximum tool executions (${cfg.maxToolCalls}) reached for this turn. Summarize what you have so far.`,
                    },
                  });
                }

                // Server-enforced destructive intent gates
                if (toolName === "cancel_order" && !allowCancelOrder) {
                  emit("tool_failed", "Blocked cancel_order without explicit cancel intent.", {
                    tool: toolName,
                    status: "failed",
                  });
                  return JSON.stringify({
                    error: {
                      code: "EXPLICIT_USER_INTENT_REQUIRED",
                      message:
                        "Order cancellation requires explicit user request. Ask the user to confirm cancellation first.",
                    },
                  });
                }

                if (toolName === "add_to_cart" && rawArgs?.mode === "clear" && !allowClearCart) {
                  emit("tool_failed", "Blocked cart clear without explicit clear intent.", {
                    tool: toolName,
                    status: "failed",
                  });
                  return JSON.stringify({
                    error: {
                      code: "EXPLICIT_USER_INTENT_REQUIRED",
                      message:
                        "Clearing the entire cart requires explicit user confirmation. Ask the user first.",
                    },
                  });
                }

                // Hard approval gate enforcement inside execute too (defense-in-depth)
                let finalArgs: Record<string, unknown> = { ...(rawArgs ?? {}) };
                if (toolName === "place_order") {
                  if (
                    !canAttemptPlaceOrder ||
                    !pendingApproval ||
                    placeOrderAlreadyAttempted ||
                    approvalRequiredThisTurn
                  ) {
                    emit("tool_failed", "Blocked unauthorized or repeated place_order attempt.", {
                      tool: toolName,
                      status: "failed",
                    });
                    return JSON.stringify({
                      error: {
                        code: "APPROVAL_REQUIRED",
                        message:
                          "Cannot place order without a fresh explicit user confirmation turn. Present the preview/challenge and wait for the user.",
                      },
                    });
                  }
                  placeOrderAlreadyAttempted = true;
                  // Server ALWAYS injects its own bound confirmation_id — never trust model/chat text!
                  finalArgs = { confirmation_id: pendingApproval.confirmationId };
                }

                // Duplicate identical call guard (prevents wasted free-tier loops & double mutations)
                const sig = `${toolName}:${JSON.stringify(finalArgs)}`;
                const prior = seenCallSignatures.get(sig);
                if (prior) {
                  return prior.result;
                }

                totalToolCalls += 1;
                const tStart = performance.now();
                emit("tool_started", `Calling ${toolName}`, {
                  tool: toolName,
                  status: "started",
                });

                const result = await mcpSession!.callTool(toolName, finalArgs);
                const durationMs = roundMs(tStart);
                toolCallDurationsMs.push({ tool: toolName, durationMs, isError: result.isError });

                if (result.isError) {
                  emit("tool_failed", `${toolName} failed (${result.errorCode ?? "TOOL_ERROR"}).`, {
                    tool: toolName,
                    status: "failed",
                    durationMs,
                  });
                  const errPayload =
                    result.text ||
                    JSON.stringify({ error: { code: result.errorCode ?? "TOOL_ERROR" } });
                  seenCallSignatures.set(sig, { result: errPayload, isError: true });
                  return errPayload;
                }

                const summary = summarizeToolSuccess(toolName, result.structuredContent);
                emit("tool_completed", summary, {
                  tool: toolName,
                  status: "completed",
                  durationMs,
                });

                // Track live state transitions cleanly (never leak raw confirmation_id in traces)
                if (toolName === "search_restaurants" || toolName === "get_menu") {
                  recommendations = extractRecommendations(toolName, result.structuredContent);
                } else if (toolName === "add_to_cart" || toolName === "view_cart") {
                  cartState = result.structuredContent;
                  if (toolName === "add_to_cart") {
                    mutatedThisTurn = true;
                    // Any cart edit invalidates pending approval server-side too!
                    pendingApproval = null;
                    deps.conversationStore.setPendingApproval(userId, conv.id, null);
                    emit("cart_updated", summary, { tool: toolName, status: "info" });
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
                    deps.conversationStore.setPendingApproval(userId, conv.id, pendingApproval);
                    approvalRequiredThisTurn = true;
                    emit(
                      "approval_required",
                      `Approval required for preview (total INR ${pendingApproval.totalInr}).`,
                      { tool: toolName, status: "info" },
                    );
                  }
                } else if (toolName === "place_order" && result.structuredContent) {
                  mutatedThisTurn = true;
                  const o = result.structuredContent;
                  if (o.status === "ADDITIONAL_CONFIRMATION_REQUIRED") {
                    if (typeof o.confirmation_id === "string") {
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
                      deps.conversationStore.setPendingApproval(userId, conv.id, pendingApproval);
                    }
                    approvalRequiredThisTurn = true;
                    emit(
                      "approval_required",
                      `Round-2 approval required (total INR ${o.totalInr ?? "?"}). No order created.`,
                      { tool: toolName, status: "info" },
                    );
                  } else if (o.status === "ORDER_CREATED") {
                    orderCreatedThisTurn = true;
                    pendingApproval = null;
                    deps.conversationStore.setPendingApproval(userId, conv.id, null);
                    cartState = {
                      ...(cartState ?? {}),
                      items: [],
                      itemCount: 0,
                      subtotalInr: 0,
                      totalInr: 0,
                    };
                    emit("order_created", `Order placed (total INR ${o.totalInr ?? "?"}).`, {
                      tool: toolName,
                      status: "info",
                    });
                  }
                } else if (toolName === "cancel_order") {
                  mutatedThisTurn = true;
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
                itemCount: Number(cartState.itemCount ?? 0),
                totalInr: Number(cartState.totalInr ?? 0),
                activeConstraints:
                  cartState.activeConstraints && typeof cartState.activeConstraints === "object"
                    ? (cartState.activeConstraints as Record<string, unknown>)
                    : {},
              }
            : null,
          pendingApproval: toPublicPendingApproval(pendingApproval),
          placeOrderEnabled: canAttemptPlaceOrder,
        });

        const messages: ModelMessage[] = [...conv.messages, { role: "user", content: message }];

        const abortSignal = AbortSignal.timeout(cfg.timeoutMs);
        const providerOptions = buildGeminiProviderOptions(deps.thinkingLevel ?? "minimal");
        let lastStepStart = performance.now();

        try {
          const gen = await generateText({
            model: deps.getModel(),
            system: `${TWIGGY_GENIE_SYSTEM_PROMPT}\n\n${dynamicContext}`,
            messages,
            tools: toolSet,
            providerOptions,
            stopWhen: isStepCount(cfg.maxSteps),
            maxOutputTokens: cfg.maxOutputTokens,
            maxRetries: 0,
            abortSignal,
            onStepFinish: () => {
              const nowMono = performance.now();
              modelStepDurationsMs.push(roundMs(lastStepStart, nowMono));
              modelStepIndex += 1;
              lastStepStart = nowMono;
            },
          });

          const assistantText =
            gen.text.trim() ||
            fallbackSummaryText({
              approvalRequiredThisTurn,
              orderCreatedThisTurn,
              pendingApproval,
            });

          deps.conversationStore.appendTurn(userId, conv.id, message, assistantText);

          const status: AgentChatResponse["status"] = approvalRequiredThisTurn
            ? "approval_required"
            : assistantText.includes("?") && totalToolCalls === 0
              ? "clarification_needed"
              : "completed";

          emit("response_completed", `Turn finished (${status}).`, { status: "info" });

          const tClean = performance.now();
          await mcpSession?.close().catch(() => {});
          internalCred.revoke();
          mcpSession = null;
          cleanupMs = roundMs(tClean);

          return {
            conversationId: conv.id,
            message: assistantText,
            status,
            recommendations,
            trace,
            cart: cartState,
            pendingApproval: toPublicPendingApproval(pendingApproval),
            usage: normalizeAgentUsage({
              modelId: deps.modelId,
              usage: gen.totalUsage ?? gen.usage,
              toolCallCount: totalToolCalls,
              modelStepCount: gen.steps.length,
            }),
            latencyMs: roundMs(startMono),
            timings: buildTimings(),
          };
        } catch (providerErr) {
          const stepElapsed = roundMs(lastStepStart);
          const classified = classifyProviderError(providerErr, deps.modelId, {
            elapsedMs: stepElapsed,
            failedStep: modelStepIndex + 1,
            abortSource: abortSignal.aborted ? "timeout" : "none",
          });

          const tClean = performance.now();
          await mcpSession?.close().catch(() => {});
          internalCred.revoke();
          mcpSession = null;
          cleanupMs = roundMs(tClean);

          // Truthful recovery when a tool mutated commerce state before model generation failed!
          if (mutatedThisTurn) {
            const recoveryMsg = orderCreatedThisTurn
              ? "Your order was placed successfully, though I hit a temporary issue formatting the final reply. Please check your order status."
              : approvalRequiredThisTurn && pendingApproval
                ? `Your order preview is ready (total INR ${pendingApproval.totalInr}) and awaits your explicit confirmation. I hit a temporary model issue while formatting the reply.`
                : "Your cart or order state was updated, though I hit a temporary issue finishing my response. Please view your cart to verify the latest state.";

            deps.conversationStore.appendTurn(userId, conv.id, message, recoveryMsg);
            emit("response_completed", "Recovered truthfully after model error post-mutation.", {
              status: "info",
            });

            return {
              conversationId: conv.id,
              message: recoveryMsg,
              status: "recovered_after_model_error",
              recommendations,
              trace,
              cart: cartState,
              pendingApproval: toPublicPendingApproval(pendingApproval),
              usage: normalizeAgentUsage({
                modelId: deps.modelId,
                toolCallCount: totalToolCalls,
                modelStepCount: modelStepIndex,
              }),
              latencyMs: roundMs(startMono),
              timings: buildTimings(),
              errorDiagnostic: classified.diagnostic,
            };
          }

          if (classified.code === "RATE_LIMITED" || classified.code === "QUOTA_EXHAUSTED") {
            emit("response_completed", `Provider rate/quota limit (${classified.code}).`, {
              status: "failed",
            });
            return {
              conversationId: conv.id,
              message: classified.message,
              status: "rate_limited",
              recommendations,
              trace,
              cart: cartState,
              pendingApproval: toPublicPendingApproval(pendingApproval),
              usage: normalizeAgentUsage({
                modelId: deps.modelId,
                toolCallCount: totalToolCalls,
                modelStepCount: modelStepIndex,
              }),
              latencyMs: roundMs(startMono),
              timings: buildTimings(),
              errorDiagnostic: classified.diagnostic,
            };
          }

          emit("response_completed", `Provider unavailable (${classified.code}).`, {
            status: "failed",
          });
          return {
            conversationId: conv.id,
            message: classified.message,
            status: "provider_unavailable",
            recommendations,
            trace,
            cart: cartState,
            pendingApproval: toPublicPendingApproval(pendingApproval),
            usage: normalizeAgentUsage({
              modelId: deps.modelId,
              toolCallCount: totalToolCalls,
              modelStepCount: modelStepIndex,
            }),
            latencyMs: roundMs(startMono),
            timings: buildTimings(),
            errorDiagnostic: classified.diagnostic,
          };
        }
      } finally {
        await mcpSession?.close().catch(() => {});
        internalCred.revoke();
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
    return `Please review and reply "confirm" to approve this order (round ${params.pendingApproval.round}, total INR ${params.pendingApproval.totalInr}).`;
  }
  return "Done! Let me know what you'd like to do next.";
}
