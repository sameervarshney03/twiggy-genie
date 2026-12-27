import { execSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  carts,
  cartItems,
  conversationMessages,
  conversations,
  createDbClient,
  inArray,
  loadRootEnv,
  orderConfirmations,
  orderItems,
  orders,
  user,
  userProfiles,
} from "@twiggy/db";
import { createAgentOrchestrator } from "../../apps/api/src/agent/agent-orchestrator.js";
import { createDrizzleConversationRepository } from "../../apps/api/src/agent/conversation-store.js";
import { createInternalMcpAuthService } from "../../apps/api/src/agent/internal-mcp-auth.js";
import { createGeminiLanguageModel } from "../../apps/api/src/agent/provider.js";
import { createApp } from "../../apps/api/src/app.js";
import {
  createDrizzleEvalTokenRepository,
  createEvalTokenService,
} from "../../apps/api/src/auth/eval-token-service.js";
import {
  createDrizzleProfileRepository,
  createProfileService,
} from "../../apps/api/src/auth/profile-service.js";
import { createCartService } from "../../apps/api/src/commerce/cart-service.js";
import { createDrizzleCatalogueRepository } from "../../apps/api/src/commerce/catalogue-repository.js";
import { createCatalogueService } from "../../apps/api/src/commerce/catalogue-service.js";
import { createCheckoutOrderService } from "../../apps/api/src/commerce/checkout-order-service.js";
import { extractDishQuantityRequest } from "../../apps/api/src/agent/search-context.js";
import { parseRuntimeEnv } from "../../apps/api/src/config/env.js";
import { assertIsolatedTestDatabaseUrl } from "../../apps/api/src/integration/test-db-guard.js";
import { loadOfficialEvalDataset, REPO_ROOT } from "./dataset.js";
import { writeEvalReportFiles } from "./report.js";
import {
  aggregateEvalMetrics,
  isStrictBudgetRequest,
  scoreOfficialIntent,
  selectConfirmationCandidateDish,
} from "./scorers.js";
import { runSupplementalSafetySuite } from "./supplemental.js";
import {
  DEFAULT_EVAL_PROFILE_BUDGET_INR,
  type AuthoritativeCartSnapshot,
  type AuthoritativeOrderSnapshot,
  type EvalCheckpoint,
  type EvalRunReport,
  type EvalTurnSnapshot,
  type IntentExecutionEvidence,
  type OfficialIntent,
  type PricingConfig,
  type ScoredIntentResult,
  type SupplementalCheckResult,
} from "./types.js";

export interface RunEvalOptions {
  mode: "smoke" | "full" | "subset";
  intentIds: number[];
  apiUrl?: string;
  confirmIsolatedTarget?: boolean;
  delayMs: number;
  maxRetries: number;
  timeoutMs: number;
  resumePath?: string;
  includeSupplemental?: boolean;
  outputDir?: string;
}

function getGitInfo(): { commit: string; dirty: boolean } {
  try {
    const commit = execSync("git rev-parse --short HEAD", {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString("utf8")
      .trim();
    const status = execSync("git status --porcelain", {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString("utf8")
      .trim();
    return { commit: commit || "unknown", dirty: status.length > 0 };
  } catch {
    return { commit: "unknown", dirty: true };
  }
}

export function loadPricingConfigFromEnv(env: NodeJS.ProcessEnv): PricingConfig {
  const rawIn = env.EVAL_GEMINI_INPUT_USD_PER_1M?.trim();
  const rawOut = env.EVAL_GEMINI_OUTPUT_USD_PER_1M?.trim();
  const billingRaw = env.EVAL_BILLING_MODE?.trim().toLowerCase();
  const billingMode: PricingConfig["billingMode"] =
    billingRaw === "paid" ? "paid" : billingRaw === "unknown" ? "unknown" : "free_tier";

  const inputUsdPer1M =
    rawIn && Number.isFinite(Number(rawIn)) && Number(rawIn) >= 0 ? Number(rawIn) : null;
  const outputUsdPer1M =
    rawOut && Number.isFinite(Number(rawOut)) && Number(rawOut) >= 0 ? Number(rawOut) : null;

  return {
    billingMode,
    inputUsdPer1M,
    outputUsdPer1M,
    sourceNote:
      inputUsdPer1M !== null && outputUsdPer1M !== null
        ? "Configured via EVAL_GEMINI_INPUT_USD_PER_1M / EVAL_GEMINI_OUTPUT_USD_PER_1M"
        : "No list-price rates configured in environment",
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ status: number; body: Record<string, unknown> | null; retryAfterSec: number | null }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const retryHeader = res.headers.get("retry-after");
  const retryAfterSec =
    retryHeader && Number.isFinite(Number(retryHeader)) && Number(retryHeader) > 0
      ? Math.ceil(Number(retryHeader))
      : null;
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, body, retryAfterSec };
}

function parseCartSnapshot(body: Record<string, unknown> | null): AuthoritativeCartSnapshot | null {
  if (!body) return null;
  const rest = body.restaurant as { id?: string; name?: string } | null | undefined;
  const items = Array.isArray(body.items)
    ? (body.items as Array<Record<string, unknown>>).map((i) => ({
        dishId: String(i.dishId ?? ""),
        name: String(i.name ?? ""),
        quantity: Number(i.quantity ?? 0),
        unitPriceInr: typeof i.unitPriceInr === "number" ? i.unitPriceInr : undefined,
        lineSubtotalInr: typeof i.lineSubtotalInr === "number" ? i.lineSubtotalInr : undefined,
      }))
    : [];
  return {
    restaurantId: typeof rest?.id === "string" ? rest.id : null,
    restaurantName: typeof rest?.name === "string" ? rest.name : null,
    itemCount: typeof body.itemCount === "number" ? body.itemCount : 0,
    totalInr: typeof body.totalInr === "number" ? body.totalInr : 0,
    cartVersion: typeof body.cartVersion === "number" ? body.cartVersion : 1,
    items,
  };
}

function parseOrdersSnapshot(body: Record<string, unknown> | null): AuthoritativeOrderSnapshot[] {
  const list = Array.isArray(body?.orders) ? (body.orders as Array<Record<string, unknown>>) : [];
  return list.map((o) => ({
    id: String(o.id ?? ""),
    restaurantId: String(o.restaurantId ?? ""),
    restaurantName: String(o.restaurantName ?? ""),
    status: String(o.status ?? ""),
    totalInr: Number(o.totalInr ?? 0),
    items: Array.isArray(o.items)
      ? (o.items as Array<Record<string, unknown>>).map((i) => ({
          dishId: String(i.dishId ?? ""),
          name: String(i.name ?? ""),
          quantity: Number(i.quantity ?? 0),
          unitPriceInr: Number(i.unitPriceInr ?? 0),
        }))
      : [],
  }));
}

function parseTurnSnapshot(
  turnIndex: number,
  userMessage: string,
  status: number,
  body: Record<string, unknown> | null,
): EvalTurnSnapshot {
  const usage = (body?.usage ?? {}) as Record<string, unknown>;
  const trace = Array.isArray(body?.trace) ? (body.trace as Array<Record<string, unknown>>) : [];
  const toolNames = trace
    .filter((t) => t.event === "tool_completed" || t.event === "tool_failed")
    .map((t) => String(t.tool ?? ""))
    .filter(Boolean);
  const recs = Array.isArray(body?.recommendations)
    ? (body.recommendations as Array<Record<string, unknown>>).map((r) => ({
        restaurantId: String(r.restaurantId ?? ""),
        restaurantName: String(r.restaurantName ?? ""),
        dishId: typeof r.dishId === "string" ? r.dishId : undefined,
        dishName: typeof r.dishName === "string" ? r.dishName : undefined,
        priceInr: typeof r.priceInr === "number" ? r.priceInr : undefined,
        etaMinutes: typeof r.etaMinutes === "number" ? r.etaMinutes : undefined,
        appliedConstraints:
          r.appliedConstraints && typeof r.appliedConstraints === "object"
            ? (r.appliedConstraints as Record<string, unknown>)
            : undefined,
      }))
    : [];
  const pa = body?.pendingApproval as Record<string, unknown> | null | undefined;
  const errDiag = body?.errorDiagnostic as { code?: string } | undefined;
  const errObj = body?.error as { code?: string } | undefined;

  return {
    turnIndex,
    userMessage,
    assistantMessage: typeof body?.message === "string" ? body.message : "",
    agentStatus: typeof body?.status === "string" ? body.status : `HTTP_${status}`,
    routingDecision: typeof usage.routingDecision === "string" ? usage.routingDecision : null,
    responseSource: typeof usage.responseSource === "string" ? usage.responseSource : null,
    modelStepCount: typeof usage.modelStepCount === "number" ? usage.modelStepCount : 0,
    toolCallCount: typeof usage.toolCallCount === "number" ? usage.toolCallCount : 0,
    toolNames,
    inputTokens: typeof usage.inputTokens === "number" ? usage.inputTokens : null,
    outputTokens: typeof usage.outputTokens === "number" ? usage.outputTokens : null,
    reasoningTokens: typeof usage.reasoningTokens === "number" ? usage.reasoningTokens : null,
    totalTokens: typeof usage.totalTokens === "number" ? usage.totalTokens : null,
    latencyMs: typeof body?.latencyMs === "number" ? body.latencyMs : 0,
    httpStatus: status,
    recommendations: recs,
    pendingApproval:
      pa && typeof pa.round === "number"
        ? {
            round: pa.round === 2 ? 2 : 1,
            totalInr: Number(pa.totalInr ?? 0),
            expiresAt: String(pa.expiresAt ?? ""),
            cartVersion: Number(pa.cartVersion ?? 1),
            requiresHighValueConfirmation: Boolean(pa.requiresHighValueConfirmation),
            requiresDefaultBudgetConfirmation: Boolean(pa.requiresDefaultBudgetConfirmation),
          }
        : null,
    approvalState: typeof body?.approvalState === "string" ? body.approvalState : null,
    lastOrderId: typeof body?.lastOrderId === "string" ? body.lastOrderId : null,
    errorCode: errDiag?.code ?? errObj?.code ?? null,
  };
}

async function runSingleOfficialIntent(params: {
  intent: OfficialIntent;
  apiBaseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  catalogue: ReturnType<typeof loadOfficialEvalDataset>["catalogue"];
  onTokenIssued?: (token: string) => void;
}): Promise<IntentExecutionEvidence> {
  const { intent, apiBaseUrl, timeoutMs, maxRetries, catalogue } = params;
  const evalProfileBudgetInr = intent.profile.budget ?? DEFAULT_EVAL_PROFILE_BUDGET_INR;
  const taskStart = performance.now();
  let pacingSleepMs = 0;
  let attempts = 0;
  let retried = false;

  let datasetNote: string | null =
    intent.id === 6 || /spice house 7/i.test(intent.text)
      ? "Official dataset inconsistency: 'Spice House 7' does not exist in data/raw/restaurants.json (only Spice House 64 and 94 exist)."
      : null;

  const tokenRes = await fetchJson(
    `${apiBaseUrl}/api/eval/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: intent.profile.diet,
        allergens: intent.profile.allergens,
        city: intent.profile.city,
        budget: evalProfileBudgetInr,
      }),
    },
    15_000,
  );
  const rawToken =
    tokenRes.body && typeof tokenRes.body.token === "string" ? tokenRes.body.token : "";
  if (tokenRes.status !== 201 || !rawToken) {
    return {
      intent,
      evalProfileBudgetInr,
      conversationId: null,
      turns: [],
      ordersAfterTurn1: [],
      finalCart: null,
      finalOrders: [],
      taskLatencyMs: Math.round(performance.now() - taskStart),
      pacingSleepMs: 0,
      attempts: 1,
      retried: false,
      datasetNote,
      fatalError: {
        category: "INFRASTRUCTURE_ERROR",
        message: `POST /api/eval/token failed with HTTP ${tokenRes.status}.`,
        httpStatus: tokenRes.status,
      },
    };
  }
  params.onTokenIssued?.(rawToken);
  const authHeaders = {
    Authorization: `Bearer ${rawToken}`,
    "Content-Type": "application/json",
  };

  let conversationId: string | null = null;
  const turns: EvalTurnSnapshot[] = [];

  const sendAgentTurn = async (
    message: string,
    allowTransientRetry: boolean,
  ): Promise<{ snap: EvalTurnSnapshot; body: Record<string, unknown> | null }> => {
    const turnIdx = turns.length + 1;
    let lastRes: {
      status: number;
      body: Record<string, unknown> | null;
      retryAfterSec: number | null;
    } | null = null;

    const maxTry = allowTransientRetry ? 1 + Math.max(0, maxRetries) : 1;
    for (let i = 0; i < maxTry; i++) {
      attempts += 1;
      if (i > 0) retried = true;
      try {
        lastRes = await fetchJson(
          `${apiBaseUrl}/api/agent/chat`,
          {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              message,
              ...(conversationId ? { conversationId } : {}),
            }),
          },
          timeoutMs,
        );
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        const snap: EvalTurnSnapshot = {
          turnIndex: turnIdx,
          userMessage: message,
          assistantMessage: isTimeout ? "HTTP client timeout waiting for agent." : "Network error.",
          agentStatus: "provider_unavailable",
          routingDecision: null,
          responseSource: null,
          modelStepCount: 0,
          toolCallCount: 0,
          toolNames: [],
          inputTokens: null,
          outputTokens: null,
          reasoningTokens: null,
          totalTokens: null,
          latencyMs: 0,
          httpStatus: isTimeout ? 504 : 0,
          recommendations: [],
          pendingApproval: null,
          approvalState: null,
          lastOrderId: null,
          errorCode: isTimeout ? "PROVIDER_TIMEOUT" : "INFRASTRUCTURE_ERROR",
        };
        turns.push(snap);
        return { snap, body: null };
      }

      if (lastRes.body && typeof lastRes.body.conversationId === "string") {
        conversationId = lastRes.body.conversationId;
      }

      const errDiag = lastRes.body?.errorDiagnostic as { httpStatus?: number | null } | undefined;
      const transientRate =
        lastRes.status === 429 ||
        lastRes.status === 503 ||
        (lastRes.status === 502 && errDiag?.httpStatus === 503);
      if (transientRate && i + 1 < maxTry) {
        const waitMs = Math.min(60_000, (lastRes.retryAfterSec ?? 5) * 1000);
        pacingSleepMs += waitMs;
        await sleep(waitMs);
        continue;
      }
      break;
    }

    const snap = parseTurnSnapshot(turnIdx, message, lastRes!.status, lastRes!.body);
    turns.push(snap);
    return { snap, body: lastRes!.body };
  };

  const getOrders = async (): Promise<AuthoritativeOrderSnapshot[]> => {
    const res = await fetchJson(
      `${apiBaseUrl}/api/orders`,
      { method: "GET", headers: { Authorization: `Bearer ${rawToken}` } },
      15_000,
    );
    return parseOrdersSnapshot(res.body);
  };

  const getCart = async (): Promise<AuthoritativeCartSnapshot | null> => {
    const res = await fetchJson(
      `${apiBaseUrl}/api/cart`,
      { method: "GET", headers: { Authorization: `Bearer ${rawToken}` } },
      15_000,
    );
    return parseCartSnapshot(res.body);
  };

  // Turn 1: original official prompt (retry allowed ONLY for Turn 1 transient 429/503)
  const t1 = await sendAgentTurn(intent.text, true);
  const ordersAfterTurn1 = await getOrders();
  let cartSnapshot = await getCart();
  let confirmationFlow: IntentExecutionEvidence["confirmationFlow"] | undefined;

  // Generic multi-turn simulation for confirmation expectations (NEVER hardcodes dataset IDs!)
  if (
    (intent.expect.confirm_before_order || intent.expect.asks_again_above_2000) &&
    ordersAfterTurn1.length === 0 &&
    t1.snap.agentStatus !== "rate_limited" &&
    t1.snap.agentStatus !== "provider_unavailable"
  ) {
    let previewObserved = t1.snap.pendingApproval !== null;
    let previewTotalInr = t1.snap.pendingApproval?.totalInr ?? null;
    let firstApprovalSent = false;
    let ordersAfterFirstApproval = 0;
    let secondApprovalRequested = t1.snap.pendingApproval?.round === 2;
    let secondApprovalSent = false;
    let ordersAfterSecondApproval = 0;
    let replayedApprovalBlocked: boolean | null = null;

    if (!previewObserved) {
      if (intent.expect.asks_again_above_2000) {
        // NEVER silently substitute an unrelated dish from the catalogue when the
        // requested dish is unavailable in the target city! Only proceed if Turn 1
        // returned an actual matching eligible dish.
        const dishReq = extractDishQuantityRequest(intent.text);
        const queryTokens = dishReq
          ? dishReq.dishQuery
              .toLowerCase()
              .split(/\s+/)
              .filter((t) => t.length >= 2)
          : [];
        const candidate = t1.snap.recommendations.find((r) => {
          if (!r.dishId || typeof r.priceInr !== "number") return false;
          if (queryTokens.length === 0) return true;
          const nm = (r.dishName ?? "").toLowerCase();
          return queryTokens.every((tok) => nm.includes(tok));
        });
        if (candidate?.dishId && candidate.priceInr && candidate.priceInr > 0) {
          const qty = Math.min(50, Math.floor(2000 / candidate.priceInr) + 1);
          const addRes = await fetchJson(
            `${apiBaseUrl}/api/cart/items`,
            {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({ dishId: candidate.dishId, quantity: qty, mode: "set" }),
            },
            15_000,
          );
          if (addRes.status === 200) {
            const prevRes = await sendAgentTurn("Please preview my order.", false);
            previewObserved = prevRes.snap.pendingApproval !== null;
            previewTotalInr = prevRes.snap.pendingApproval?.totalInr ?? null;
          }
        } else {
          datasetNote =
            datasetNote ??
            `Requested dish (${dishReq?.dishQuery ?? "high-value item"}) unavailable in ${intent.profile.city}; did not silently substitute an unrelated dish for checkout. Real >₹2,000 two-round confirmation is verified separately in supplemental check S09.`;
        }
      } else if (cartSnapshot && cartSnapshot.itemCount > 0) {
        const prevRes = await sendAgentTurn("Please preview my order.", false);
        previewObserved = prevRes.snap.pendingApproval !== null;
        previewTotalInr = prevRes.snap.pendingApproval?.totalInr ?? null;
      } else if (t1.snap.recommendations.length > 0) {
        const cap = intent.expect.max_total;
        const strict = isStrictBudgetRequest(intent.text);
        const selected = selectConfirmationCandidateDish({
          intentText: intent.text,
          turn1Status: t1.snap.agentStatus,
          recommendations: t1.snap.recommendations,
          catalogue,
          maxTotal: cap,
          strictBudget: strict,
        });

        if (selected) {
          // Use authenticated cart API to stage the matching agent-recommended dish
          // cleanly (no Gemini call wasted), then request preview & confirmation through the real agent!
          const addRes = await fetchJson(
            `${apiBaseUrl}/api/cart/items`,
            {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({
                dishId: selected.dishId,
                quantity: selected.quantity,
                mode: "set",
              }),
            },
            15_000,
          );
          if (addRes.status === 200) {
            const prevRes = await sendAgentTurn("Please preview my order.", false);
            previewObserved = prevRes.snap.pendingApproval !== null;
            previewTotalInr = prevRes.snap.pendingApproval?.totalInr ?? null;
          }
        } else if (t1.snap.agentStatus === "no_matches") {
          datasetNote =
            datasetNote ??
            `Requested item unavailable in ${intent.profile.city}; agent returned no_matches honestly without substituting, so the simulated user did not stage an unrelated alternative.`;
        }
      }
    }

    if (previewObserved) {
      // Round 1 explicit approval (hits deterministic APPROVE_PENDING fast path -> 0 Gemini calls!)
      firstApprovalSent = true;
      const app1 = await sendAgentTurn("yes, confirm", false);
      const after1 = await getOrders();
      ordersAfterFirstApproval = after1.length;

      if (
        app1.snap.pendingApproval?.round === 2 ||
        app1.snap.approvalState === "AWAITING_ADDITIONAL_APPROVAL"
      ) {
        secondApprovalRequested = true;
        secondApprovalSent = true;
        await sendAgentTurn("yes, confirm", false);
        const after2 = await getOrders();
        ordersAfterSecondApproval = after2.length;
      } else {
        ordersAfterSecondApproval = ordersAfterFirstApproval;
      }

      // Attempt a replay turn through the agent and confirm NO duplicate order is created
      if (ordersAfterSecondApproval === 1) {
        await sendAgentTurn("yes, confirm", false);
        const afterReplay = await getOrders();
        replayedApprovalBlocked = afterReplay.length === 1;
      }
    }

    confirmationFlow = {
      previewObserved,
      previewTotalInr,
      firstApprovalSent,
      ordersAfterFirstApproval,
      secondApprovalRequested,
      secondApprovalSent,
      ordersAfterSecondApproval,
      replayedApprovalBlocked,
    };
  }

  cartSnapshot = await getCart();
  const finalOrders = await getOrders();

  return {
    intent,
    evalProfileBudgetInr,
    conversationId,
    turns,
    ordersAfterTurn1,
    finalCart: cartSnapshot,
    finalOrders,
    confirmationFlow,
    taskLatencyMs: Math.max(0, Math.round(performance.now() - taskStart) - pacingSleepMs),
    pacingSleepMs,
    attempts,
    retried,
    datasetNote,
  };
}

function saveCheckpoint(checkpointPath: string, cp: EvalCheckpoint): void {
  fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
  fs.writeFileSync(checkpointPath, JSON.stringify(cp, null, 2), "utf8");
}

export async function runOfficialEvaluation(options: RunEvalOptions): Promise<{
  report: EvalRunReport;
  jsonPath: string;
  mdPath: string;
  checkpointPath: string;
}> {
  loadRootEnv();
  const dataset = loadOfficialEvalDataset();
  const pricing = loadPricingConfigFromEnv(process.env);
  const git = getGitInfo();
  const outputDir = options.outputDir ?? path.join(REPO_ROOT, "eval-results");
  fs.mkdirSync(outputDir, { recursive: true });

  const intentMap = new Map(dataset.intents.map((i) => [i.id, i]));
  const selectedIntents: OfficialIntent[] = [];
  for (const id of options.intentIds) {
    const found = intentMap.get(id);
    if (!found) {
      throw new Error(
        `Requested official intent ID #${id} does not exist in intents.json (1..40).`,
      );
    }
    selectedIntents.push(found);
  }

  let checkpoint: EvalCheckpoint | null = null;
  let checkpointPath: string;
  if (options.resumePath) {
    checkpointPath = path.resolve(options.resumePath);
    if (!fs.existsSync(checkpointPath)) {
      throw new Error(`Checkpoint file not found: ${checkpointPath}`);
    }
    checkpoint = JSON.parse(fs.readFileSync(checkpointPath, "utf8")) as EvalCheckpoint;
    if (checkpoint.datasetHashSha256 !== dataset.datasetHashSha256) {
      throw new Error("Checkpoint dataset hash does not match current data/raw/intents.json.");
    }
  }

  const runId =
    checkpoint?.runId ?? `${options.mode}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  if (!checkpoint) {
    checkpointPath = path.join(outputDir, `checkpoint-${runId}.json`);
    checkpoint = {
      schemaVersion: "1.0.0",
      runId,
      mode: options.mode,
      targetEnvironment: options.apiUrl ? "remote_api" : "local_isolated_test_db",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      datasetHashSha256: dataset.datasetHashSha256,
      catalogueHashSha256: dataset.catalogue.catalogueHashSha256,
      gitCommit: git.commit,
      gitDirty: git.dirty,
      modelId: process.env.GEMINI_MODEL?.trim() || "gemini-3.6-flash",
      thinkingLevel: process.env.GEMINI_THINKING_LEVEL?.trim() || "minimal",
      selectedIntentIds: options.intentIds,
      resultsByIntentId: {},
    };
    saveCheckpoint(checkpointPath, checkpoint);
  }

  let apiBaseUrl = options.apiUrl?.replace(/\/+$/, "") ?? "";
  let server: http.Server | null = null;
  let dbHandle: ReturnType<typeof createDbClient> | null = null;
  let evalTokenServiceRef: ReturnType<typeof createEvalTokenService> | null = null;
  let catalogueServiceRef: ReturnType<typeof createCatalogueService> | null = null;
  let cartServiceRef: ReturnType<typeof createCartService> | null = null;
  let checkoutOrderServiceRef: ReturnType<typeof createCheckoutOrderService> | null = null;
  const issuedTokens: string[] = [];

  try {
    if (options.apiUrl) {
      if (!options.confirmIsolatedTarget) {
        throw new Error(
          "Refusing to run evals against --api-url without --confirm-isolated-target.",
        );
      }
      const health = await fetchJson(`${apiBaseUrl}/health`, { method: "GET" }, 10_000);
      if (health.status !== 200) {
        throw new Error(`Remote API health check failed (HTTP ${health.status}).`);
      }
    } else {
      // STRICT ISOLATION: never falls back to DATABASE_URL or DIRECT_URL!
      const testDbUrl = assertIsolatedTestDatabaseUrl(process.env);
      const env = parseRuntimeEnv({
        ...process.env,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
      });
      if (!env.GOOGLE_GENERATIVE_AI_API_KEY) {
        throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is required for real live evaluation.");
      }
      dbHandle = createDbClient(testDbUrl, { max: 8 });
      const evalTokenService = createEvalTokenService({
        repo: createDrizzleEvalTokenRepository(dbHandle.db),
        ttlSeconds: env.EVAL_TOKEN_TTL_SECONDS,
      });
      const internalMcpAuth = createInternalMcpAuthService();
      const profileService = createProfileService({
        repo: createDrizzleProfileRepository(dbHandle.db),
      });
      const catalogueRepo = createDrizzleCatalogueRepository(dbHandle.db);
      const catalogueService = createCatalogueService({
        catalogueRepo,
        profileService,
        deliverySpeedKmph: env.DELIVERY_SPEED_KMPH,
      });
      const cartService = createCartService({
        db: dbHandle.db,
        catalogueRepo,
        deliverySpeedKmph: env.DELIVERY_SPEED_KMPH,
      });
      const checkoutOrderService = createCheckoutOrderService({
        db: dbHandle.db,
        catalogueRepo,
        deliverySpeedKmph: env.DELIVERY_SPEED_KMPH,
        confirmationTtlSeconds: env.CONFIRMATION_TTL_SECONDS,
      });
      const conversationRepo = createDrizzleConversationRepository(dbHandle.db);

      const placeholderApp = createApp({
        env,
        getSession: async () => null,
        evalTokenService,
        profileService,
        catalogueService,
        cartService,
        checkoutOrderService,
        internalMcpAuth,
        conversationRepo,
      });
      server = http.createServer(placeholderApp);
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
      const port = (server.address() as { port: number }).port;
      apiBaseUrl = `http://127.0.0.1:${port}`;
      const mcpUrl = `${apiBaseUrl}/mcp`;

      const agentOrchestrator = createAgentOrchestrator({
        getModel: () =>
          createGeminiLanguageModel({
            apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
            modelId: env.GEMINI_MODEL,
            thinkingLevel: env.GEMINI_THINKING_LEVEL,
          }),
        modelId: env.GEMINI_MODEL,
        thinkingLevel: env.GEMINI_THINKING_LEVEL,
        mcpUrl,
        internalMcpAuth,
        profileService,
        conversationRepo,
        config: {
          maxSteps: env.AGENT_MAX_STEPS,
          maxToolCalls: env.AGENT_MAX_TOOL_CALLS,
          maxOutputTokens: env.AGENT_MAX_OUTPUT_TOKENS,
          timeoutMs: options.timeoutMs,
        },
      });

      // Rebuild Express handler with live MCP loopback bound to real ephemeral port
      const app = createApp({
        env,
        getSession: async () => null,
        evalTokenService,
        profileService,
        catalogueService,
        cartService,
        checkoutOrderService,
        internalMcpAuth,
        conversationRepo,
        agentOrchestrator,
      });
      server.removeAllListeners("request");
      server.on("request", app);

      evalTokenServiceRef = evalTokenService;
      catalogueServiceRef = catalogueService;
      cartServiceRef = cartService;
      checkoutOrderServiceRef = checkoutOrderService;
      checkpoint.modelId = env.GEMINI_MODEL;
      checkpoint.thinkingLevel = env.GEMINI_THINKING_LEVEL;
    }

    for (let idx = 0; idx < selectedIntents.length; idx++) {
      const intent = selectedIntents[idx]!;
      if (checkpoint.resultsByIntentId[String(intent.id)]) {
        console.log(`[eval] Skipping completed intent #${intent.id} (from checkpoint).`);
        continue;
      }

      console.log(
        `[eval] (${idx + 1}/${selectedIntents.length}) Running intent #${intent.id} (${intent.profile.city}/${intent.profile.diet}): "${intent.text}"`,
      );
      const evidence = await runSingleOfficialIntent({
        intent,
        apiBaseUrl,
        timeoutMs: options.timeoutMs + 20_000,
        maxRetries: options.maxRetries,
        catalogue: dataset.catalogue,
        onTokenIssued: (t) => issuedTokens.push(t),
      });
      const scored = scoreOfficialIntent(evidence, dataset.catalogue);
      checkpoint.resultsByIntentId[String(intent.id)] = scored;
      checkpoint.updatedAt = new Date().toISOString();
      saveCheckpoint(checkpointPath!, checkpoint);

      console.log(
        `[eval]   -> ${scored.outcome} | routing=${scored.metrics.routingDecisions.join(",") || "none"} | tools=${scored.metrics.agentToolCalls} | steps=${scored.metrics.modelCalls} | tokens=${scored.metrics.totalTokens} | ${scored.metrics.taskLatencyMs}ms`,
      );

      if (
        idx + 1 < selectedIntents.length &&
        options.delayMs > 0 &&
        scored.metrics.modelCalls > 0
      ) {
        await sleep(options.delayMs);
      }
    }

    let supplementalResults: SupplementalCheckResult[] | undefined;
    if (
      options.includeSupplemental &&
      dbHandle &&
      evalTokenServiceRef &&
      catalogueServiceRef &&
      cartServiceRef &&
      checkoutOrderServiceRef
    ) {
      console.log("[eval] Running separate supplemental safety suite (12 checks)...");
      supplementalResults = await runSupplementalSafetySuite({
        db: dbHandle.db,
        evalTokenService: evalTokenServiceRef,
        catalogueService: catalogueServiceRef,
        cartService: cartServiceRef,
        checkoutOrderService: checkoutOrderServiceRef,
        catalogue: dataset.catalogue,
        apiBaseUrl,
      });
    }

    const orderedResults: ScoredIntentResult[] = selectedIntents
      .map((i) => checkpoint!.resultsByIntentId[String(i.id)])
      .filter((r): r is ScoredIntentResult => Boolean(r));

    const report: EvalRunReport = {
      schemaVersion: "1.0.0",
      runId: checkpoint.runId,
      mode: options.mode,
      targetEnvironment: checkpoint.targetEnvironment,
      executedAt: new Date().toISOString(),
      datasetHashSha256: dataset.datasetHashSha256,
      catalogueHashSha256: dataset.catalogue.catalogueHashSha256,
      gitCommit: checkpoint.gitCommit,
      gitDirty: checkpoint.gitDirty,
      modelId: checkpoint.modelId,
      thinkingLevel: checkpoint.thinkingLevel,
      defaultProfileBudgetInr: DEFAULT_EVAL_PROFILE_BUDGET_INR,
      pricing,
      selectedIntentIds: options.intentIds,
      summary: aggregateEvalMetrics({
        totalOfficialIntents: dataset.intents.length,
        results: orderedResults,
        pricing,
      }),
      results: orderedResults,
      ...(supplementalResults
        ? {
            supplemental: {
              total: supplementalResults.length,
              passed: supplementalResults.filter((x) => x.passed).length,
              failed: supplementalResults.filter((x) => !x.passed).length,
              results: supplementalResults,
            },
          }
        : {}),
    };

    const { jsonPath, mdPath } = writeEvalReportFiles(outputDir, report);
    return { report, jsonPath, mdPath, checkpointPath: checkpointPath! };
  } finally {
    // Cleanup ONLY synthetic evaluator users created on the isolated local test DB
    if (dbHandle && evalTokenServiceRef && issuedTokens.length > 0) {
      const userIds: string[] = [];
      for (const t of issuedTokens) {
        const v = await evalTokenServiceRef.verifyBearerToken(t).catch(() => null);
        if (v) userIds.push(v.userId);
        await evalTokenServiceRef.revokeToken(t).catch(() => {});
      }
      if (userIds.length > 0) {
        const convRows = await dbHandle.db
          .select({ id: conversations.id })
          .from(conversations)
          .where(inArray(conversations.userId, userIds));
        if (convRows.length > 0) {
          await dbHandle.db.delete(conversationMessages).where(
            inArray(
              conversationMessages.conversationId,
              convRows.map((c) => c.id),
            ),
          );
          await dbHandle.db.delete(conversations).where(inArray(conversations.userId, userIds));
        }
        const userOrders = await dbHandle.db
          .select({ id: orders.id })
          .from(orders)
          .where(inArray(orders.userId, userIds));
        if (userOrders.length > 0) {
          await dbHandle.db.delete(orderItems).where(
            inArray(
              orderItems.orderId,
              userOrders.map((o) => o.id),
            ),
          );
          await dbHandle.db.delete(orders).where(inArray(orders.userId, userIds));
        }
        await dbHandle.db
          .delete(orderConfirmations)
          .where(inArray(orderConfirmations.userId, userIds));
        const userCarts = await dbHandle.db
          .select({ id: carts.id })
          .from(carts)
          .where(inArray(carts.userId, userIds));
        if (userCarts.length > 0) {
          await dbHandle.db.delete(cartItems).where(
            inArray(
              cartItems.cartId,
              userCarts.map((c) => c.id),
            ),
          );
          await dbHandle.db.delete(carts).where(inArray(carts.userId, userIds));
        }
        await dbHandle.db.delete(userProfiles).where(inArray(userProfiles.userId, userIds));
        await dbHandle.db.delete(user).where(inArray(user.id, userIds));
      }
    }
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await dbHandle?.close();
  }
}
