import { createGoogle } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import { type AgentUsage, type ProviderDiagnostic } from "./agent-schemas.js";

export type GeminiThinkingLevel = "minimal" | "low" | "medium" | "high";

export interface GeminiProviderConfig {
  apiKey?: string;
  modelId: string;
  thinkingLevel?: GeminiThinkingLevel;
}

export function createGeminiLanguageModel(config: GeminiProviderConfig): LanguageModel {
  if (!config.apiKey || config.apiKey.trim().length === 0) {
    throw new GeminiProviderError(
      "PROVIDER_NOT_CONFIGURED",
      "GOOGLE_GENERATIVE_AI_API_KEY is not configured on the server.",
      503,
    );
  }
  const google = createGoogle({ apiKey: config.apiKey });
  return google(config.modelId);
}

/**
 * Builds typed `@ai-sdk/google` providerOptions configuring `thinkingLevel`
 * without setting conflicting `thinkingBudget`, and keeping hidden thoughts out
 * of client-facing outputs.
 */
export function buildGeminiProviderOptions(thinkingLevel: GeminiThinkingLevel = "minimal") {
  return {
    google: {
      thinkingConfig: {
        thinkingLevel,
        includeThoughts: false,
      },
    },
  } as const;
}

export type ProviderErrorCode =
  | "PROVIDER_NOT_CONFIGURED"
  | "INVALID_API_KEY"
  | "QUOTA_EXHAUSTED"
  | "RATE_LIMITED"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_UNAVAILABLE"
  | "INVALID_TOOL_SCHEMA"
  | "MODEL_UNAVAILABLE"
  | "INVALID_PROVIDER_REQUEST"
  | "INTERNAL_AGENT_ERROR";

export class GeminiProviderError extends Error {
  public readonly code: ProviderErrorCode;
  public readonly statusCode: number;
  public readonly retryAfterSeconds?: number;
  public readonly diagnostic: ProviderDiagnostic;

  constructor(
    code: ProviderErrorCode,
    message: string,
    statusCode: number,
    options?: {
      retryAfterSeconds?: number;
      diagnostic?: Partial<ProviderDiagnostic>;
    },
  ) {
    super(message);
    this.name = "GeminiProviderError";
    this.code = code;
    this.statusCode = statusCode;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.diagnostic = {
      code,
      category: options?.diagnostic?.category ?? code,
      httpStatus: options?.diagnostic?.httpStatus ?? null,
      sdkErrorClass: options?.diagnostic?.sdkErrorClass ?? null,
      retryAfterSeconds: options?.retryAfterSeconds ?? null,
      abortSource: options?.diagnostic?.abortSource ?? "none",
      failedStep: options?.diagnostic?.failedStep ?? null,
      elapsedMs: options?.diagnostic?.elapsedMs ?? 0,
      finishReason: options?.diagnostic?.finishReason ?? null,
      sanitizedDetail: options?.diagnostic?.sanitizedDetail ?? null,
    };
  }
}

export const DEFAULT_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;
const MIN_COOLDOWN_SECONDS = 10;
const MAX_COOLDOWN_SECONDS = 24 * 60 * 60;

export interface ActiveQuotaCooldown {
  reason: "QUOTA_EXHAUSTED";
  retryAfterSeconds: number;
  cooldownUntilIso: string;
}

export interface ProviderQuotaGuard {
  getActiveCooldown(): ActiveQuotaCooldown | null;
  recordError(err: GeminiProviderError): void;
  clear(): void;
}

/**
 * Lightweight process-local cooldown guard for confirmed Gemini daily quota
 * exhaustion (`QUOTA_EXHAUSTED`).
 *
 * Intentionally does NOT trip on temporary RPM limits (`RATE_LIMITED`) or
 * transient `503` outages (`PROVIDER_UNAVAILABLE`), so normal retries recover
 * quickly while daily exhaustion avoids pointless repeated calls.
 */
export function createProviderQuotaGuard(options?: {
  defaultCooldownMs?: number;
  now?: () => number;
}): ProviderQuotaGuard {
  const defaultCooldownMs = options?.defaultCooldownMs ?? DEFAULT_QUOTA_COOLDOWN_MS;
  const nowFn = options?.now ?? (() => Date.now());
  let cooldownUntilMs: number | null = null;

  return {
    getActiveCooldown() {
      if (cooldownUntilMs === null) return null;
      const remainingMs = cooldownUntilMs - nowFn();
      if (remainingMs <= 0) {
        cooldownUntilMs = null;
        return null;
      }
      return {
        reason: "QUOTA_EXHAUSTED",
        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
        cooldownUntilIso: new Date(cooldownUntilMs).toISOString(),
      };
    },
    recordError(err) {
      if (err.code !== "QUOTA_EXHAUSTED") {
        return;
      }
      const rawSeconds =
        typeof err.retryAfterSeconds === "number" && Number.isFinite(err.retryAfterSeconds)
          ? err.retryAfterSeconds
          : Math.ceil(defaultCooldownMs / 1000);
      const clampedSeconds = Math.min(
        MAX_COOLDOWN_SECONDS,
        Math.max(MIN_COOLDOWN_SECONDS, Math.ceil(rawSeconds)),
      );
      cooldownUntilMs = nowFn() + clampedSeconds * 1000;
    },
    clear() {
      cooldownUntilMs = null;
    },
  };
}

export function scrubSecrets(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[REDACTED_DB_URL]")
    .replace(/key=[0-9A-Za-z_-]+/gi, "key=[REDACTED]")
    .replace(/x-goog-api-key[:=]\s*\S+/gi, "x-goog-api-key=[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/tgimcp_[A-Za-z0-9_-]+/g, "[REDACTED_INTERNAL_TOKEN]")
    .replace(/https?:\/\/\S*\?[^\s"']+/gi, "[REDACTED_URL]");
}

function unwrapNestedError(err: unknown): {
  status: number | null;
  sdkErrorClass: string | null;
  combinedMessage: string;
  responseBodySnippet: string | null;
  retryAfterSeconds: number | undefined;
  finishReason: string | null;
} {
  let status: number | null = null;
  let sdkErrorClass: string | null = null;
  let retryAfterSeconds: number | undefined;
  let finishReason: string | null = null;
  let responseBodySnippet: string | null = null;
  const messages: string[] = [];

  const queue: unknown[] = [err];
  const visited = new Set<unknown>();
  let depth = 0;

  while (queue.length > 0 && depth < 6) {
    depth += 1;
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);

    if (current instanceof Error) {
      if (!sdkErrorClass) sdkErrorClass = current.name;
      if (current.message) messages.push(current.message);
    } else if (typeof current === "string") {
      messages.push(current);
    }

    if (typeof current === "object") {
      const obj = current as Record<string, unknown>;
      if (status === null) {
        if (typeof obj.statusCode === "number") status = obj.statusCode;
        else if (typeof obj.status === "number") status = obj.status;
      }
      if (!retryAfterSeconds && obj.responseHeaders && typeof obj.responseHeaders === "object") {
        const hdrs = obj.responseHeaders as Record<string, unknown>;
        const raw = hdrs["retry-after"] ?? hdrs["Retry-After"];
        const num = Number(raw);
        if (Number.isFinite(num) && num > 0) retryAfterSeconds = Math.ceil(num);
      }
      if (!finishReason && typeof obj.finishReason === "string") {
        finishReason = obj.finishReason;
      }
      if (!responseBodySnippet && typeof obj.responseBody === "string") {
        try {
          const parsed = JSON.parse(obj.responseBody) as {
            error?: {
              status?: string;
              message?: string;
              details?: Array<{ retryDelay?: string; "@type"?: string }>;
            };
          };
          const errStatus = parsed.error?.status;
          const errMsg = parsed.error?.message;
          if (errStatus || errMsg) {
            responseBodySnippet = scrubSecrets(
              [errStatus, errMsg].filter(Boolean).join(": "),
            ).slice(0, 220);
          }
          if (!retryAfterSeconds && Array.isArray(parsed.error?.details)) {
            for (const detail of parsed.error.details) {
              if (typeof detail?.retryDelay === "string") {
                const dm = detail.retryDelay.match(/^(\d+(?:\.\d+)?)s$/i);
                if (dm && dm[1]) {
                  const secs = Math.ceil(Number(dm[1]));
                  if (Number.isFinite(secs) && secs > 0) {
                    retryAfterSeconds = secs;
                    break;
                  }
                }
              }
            }
          }
        } catch {
          responseBodySnippet = null;
        }
      }
      if (obj.lastError) queue.push(obj.lastError);
      if (obj.cause) queue.push(obj.cause);
      if (Array.isArray(obj.errors)) {
        for (const sub of obj.errors.slice(0, 3)) queue.push(sub);
      }
    }
  }

  return {
    status,
    sdkErrorClass,
    combinedMessage: scrubSecrets(messages.join(" | ")),
    responseBodySnippet,
    retryAfterSeconds,
    finishReason,
  };
}

/**
 * Classifies Gemini/AI SDK errors safely with nested error inspection while
 * NEVER exposing API keys, credential-bearing URLs, raw request bodies, or prompts.
 */
export function classifyProviderError(
  err: unknown,
  modelId: string,
  meta?: {
    elapsedMs?: number;
    failedStep?: number | null;
    abortSource?: ProviderDiagnostic["abortSource"];
  },
): GeminiProviderError {
  if (err instanceof GeminiProviderError) {
    return err;
  }

  const info = unwrapNestedError(err);
  const msg = [info.combinedMessage, info.responseBodySnippet].filter(Boolean).join(" | ");
  const elapsedMs = Math.max(0, Math.round(meta?.elapsedMs ?? 0));
  const failedStep = meta?.failedStep ?? null;
  const detail = (info.responseBodySnippet ?? msg.slice(0, 220)) || null;

  const baseDiag = (
    category: string,
    abortSource: ProviderDiagnostic["abortSource"] = meta?.abortSource ?? "none",
  ): Partial<ProviderDiagnostic> => ({
    category,
    httpStatus: info.status,
    sdkErrorClass: info.sdkErrorClass,
    abortSource,
    failedStep,
    elapsedMs,
    finishReason: info.finishReason,
    sanitizedDetail: detail,
  });

  if (info.sdkErrorClass === "TimeoutError" || /timed?\s*out|deadline_exceeded/i.test(msg)) {
    return new GeminiProviderError(
      "PROVIDER_TIMEOUT",
      "The AI assistant timed out waiting for the model provider. Please retry.",
      504,
      { diagnostic: baseDiag("timeout", "timeout") },
    );
  }

  if (info.sdkErrorClass === "AbortError" || /\baborted\b/i.test(msg)) {
    return new GeminiProviderError(
      "PROVIDER_TIMEOUT",
      "The AI request was aborted before completion.",
      504,
      { diagnostic: baseDiag("abort", meta?.abortSource ?? "client_abort") },
    );
  }

  if (
    /\b(?:401|403)\b|invalid\s+api[_ ]?key|api[_ ]?key.*invalid|permission_denied|unauthenticated/i.test(
      msg,
    ) ||
    info.status === 401 ||
    info.status === 403
  ) {
    return new GeminiProviderError(
      "INVALID_API_KEY",
      "Gemini provider rejected the configured API credentials.",
      502,
      { diagnostic: baseDiag("auth") },
    );
  }

  if (
    /quota|resource_exhausted|exceeded your current quota|daily limit|per[- ]?day|perday/i.test(
      msg,
    ) &&
    !/per[- ]minute|perminute|\brpm\b/i.test(msg)
  ) {
    return new GeminiProviderError(
      "QUOTA_EXHAUSTED",
      `Gemini free-tier quota appears exhausted.${info.retryAfterSeconds ? ` Retry after ~${info.retryAfterSeconds}s.` : ""} Please wait and try again.`,
      429,
      { retryAfterSeconds: info.retryAfterSeconds, diagnostic: baseDiag("quota") },
    );
  }

  if (info.status === 429 || /\b429\b|rate[- ]?limit|too many requests/i.test(msg)) {
    const suffix = info.retryAfterSeconds ? ` Retry after ~${info.retryAfterSeconds}s.` : "";
    return new GeminiProviderError(
      "RATE_LIMITED",
      `Gemini free-tier rate limit reached.${suffix} Please wait briefly and try again.`,
      429,
      { retryAfterSeconds: info.retryAfterSeconds, diagnostic: baseDiag("rate_limit") },
    );
  }

  if (
    /reference to undefined schema|invalid_argument.*(schema|function_declarations|parameters)|schema.*invalid/i.test(
      msg,
    )
  ) {
    return new GeminiProviderError(
      "INVALID_TOOL_SCHEMA",
      "A tool schema sent to Gemini was rejected by the provider.",
      502,
      { diagnostic: baseDiag("schema") },
    );
  }

  if (info.status === 404 || /model.*not found|unsupported model|is not supported/i.test(msg)) {
    return new GeminiProviderError(
      "MODEL_UNAVAILABLE",
      `Configured Gemini model '${modelId}' is unavailable for this API key.`,
      502,
      { diagnostic: baseDiag("model_unavailable") },
    );
  }

  if (info.status === 400 || /invalid_argument|malformed request/i.test(msg)) {
    return new GeminiProviderError(
      "INVALID_PROVIDER_REQUEST",
      "The provider rejected the generation request as invalid.",
      502,
      { diagnostic: baseDiag("invalid_request") },
    );
  }

  if (
    info.status === 500 ||
    info.status === 502 ||
    info.status === 503 ||
    info.status === 504 ||
    /high demand|overloaded|unavailable|service unavailable/i.test(msg)
  ) {
    return new GeminiProviderError(
      "PROVIDER_UNAVAILABLE",
      "Gemini provider is temporarily unavailable or under high demand. Please retry shortly.",
      503,
      { retryAfterSeconds: info.retryAfterSeconds, diagnostic: baseDiag("unavailable") },
    );
  }

  return new GeminiProviderError(
    "INTERNAL_AGENT_ERROR",
    "The AI provider returned an unexpected error while generating a response.",
    502,
    { diagnostic: baseDiag("unknown") },
  );
}

export interface ProviderUsageInput {
  inputTokens?: number | { total?: number | undefined };
  outputTokens?: number | { total?: number | undefined; reasoning?: number | undefined };
  outputTokenDetails?: { textTokens?: number | undefined; reasoningTokens?: number | undefined };
  reasoningTokens?: number;
  totalTokens?: number;
}

/**
 * Normalizes AI SDK v7 usage metrics WITHOUT double-counting reasoning tokens
 * (provider `outputTokens` already encompasses `outputTokenDetails.reasoningTokens`).
 * Keeps unavailable values `null` and marks cost `unavailable` honestly.
 */
export function normalizeAgentUsage(params: {
  modelId: string;
  usage?: ProviderUsageInput;
  toolCallCount: number;
  modelStepCount: number;
}): AgentUsage {
  const u = params.usage;

  const inputTokens =
    u === undefined
      ? null
      : typeof u.inputTokens === "number"
        ? u.inputTokens
        : typeof u.inputTokens?.total === "number"
          ? u.inputTokens.total
          : null;

  const outputTokens =
    u === undefined
      ? null
      : typeof u.outputTokens === "number"
        ? u.outputTokens
        : typeof u.outputTokens?.total === "number"
          ? u.outputTokens.total
          : null;

  const reasoningTokens =
    u === undefined
      ? null
      : typeof u.outputTokenDetails?.reasoningTokens === "number"
        ? u.outputTokenDetails.reasoningTokens
        : "reasoningTokens" in u && typeof u.reasoningTokens === "number"
          ? u.reasoningTokens
          : typeof u.outputTokens === "object" && typeof u.outputTokens?.reasoning === "number"
            ? u.outputTokens.reasoning
            : null;

  const explicitTotal =
    u && "totalTokens" in u && typeof u.totalTokens === "number" ? u.totalTokens : null;

  const computedTotal =
    explicitTotal !== null
      ? explicitTotal
      : inputTokens !== null && outputTokens !== null
        ? inputTokens + outputTokens
        : null;

  return {
    modelId: params.modelId,
    inputTokens,
    outputTokens,
    reasoningTokens,
    totalTokens: computedTotal,
    toolCallCount: params.toolCallCount,
    modelStepCount: params.modelStepCount,
    costStatus: "unavailable",
    costNote:
      "Actual billed cost cannot be determined from API usage alone (free-tier vs paid-tier pricing differs).",
  };
}
