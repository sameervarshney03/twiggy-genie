import { Writable } from "node:stream";
import { MCP_TOOL_NAMES, type McpToolName } from "@twiggy/shared";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { ProfileService } from "../auth/profile-service.js";
import { parseEnv } from "../config/env.js";
import { createLogger, sanitizeErrorForLog } from "../config/logger.js";
import { createErrorHandler } from "../middleware/error-handler.js";
import { createAgentOrchestrator } from "./agent-orchestrator.js";
import { isExplicitPreviewOrderMessage } from "./approval-gate.js";
import { createInMemoryConversationStore } from "./conversation-store.js";
import { createInternalMcpAuthService } from "./internal-mcp-auth.js";
import type { TwiggyMcpClientSession } from "./mcp-client.js";
import {
  classifyProviderError,
  createProviderQuotaGuard,
  type ProviderQuotaGuard,
} from "./provider.js";
import { assessHighConfidenceSearchIntent } from "./search-context.js";

function makeUsage() {
  return {
    inputTokens: { total: 24, noCache: 24, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 8, text: 8, reasoning: 0 },
  };
}

function makeProfile(overrides?: {
  diet?: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens?: string[];
  defaultBudgetInr?: number;
}): ProfileService {
  return {
    getProfile: async (userId) => ({
      isComplete: true,
      missingFields: [],
      profile: {
        userId,
        city: "Bengaluru",
        address: null,
        lat: null,
        lng: null,
        diet: overrides?.diet ?? "veg",
        allergens: overrides?.allergens ?? [],
        defaultBudgetInr: overrides?.defaultBudgetInr ?? 500,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }),
    updateProfile: async () => {
      throw new Error("not used");
    },
  };
}

function makeMcpSession(params: {
  calls: Array<{ name: McpToolName; args: Record<string, unknown> }>;
  cartTotalInr?: number;
  cartItemCount?: number;
  cartVersion?: number;
  confirmationId?: string;
}): TwiggyMcpClientSession {
  const itemCount = params.cartItemCount ?? 1;
  const totalInr = params.cartTotalInr ?? 280;
  const cartVersion = params.cartVersion ?? 2;
  const confirmationId = params.confirmationId ?? "conf-secret-12345";

  return {
    tools: MCP_TOOL_NAMES.map((name) => ({
      name,
      description: `Tool ${name}`,
      inputSchema: { type: "object", properties: {} },
    })),
    timings: { connectMs: 3, toolDiscoveryMs: 6 },
    async callTool(name, args) {
      params.calls.push({ name, args });
      if (name === "view_cart") {
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            cartVersion,
            itemCount,
            subtotalInr: itemCount > 0 ? totalInr : 0,
            totalInr: itemCount > 0 ? totalInr : 0,
            restaurant: itemCount > 0 ? { id: "R001", name: "Spice Garden 1" } : null,
            items:
              itemCount > 0
                ? [
                    {
                      dishId: "D0001",
                      name: "Masala Dosa",
                      quantity: itemCount,
                      lineSubtotalInr: totalInr,
                    },
                  ]
                : [],
          },
        };
      }
      if (name === "preview_order") {
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            confirmation_id: confirmationId,
            totalInr,
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
            reasons: totalInr > 2000 ? ["Order exceeds INR 2,000."] : [],
            requiredNextAction: "EXPLICIT_USER_CONFIRMATION",
            cart: {
              cartVersion,
              itemCount,
              totalInr,
              restaurant: { id: "R001", name: "Spice Garden 1" },
              items: [
                {
                  dishId: "D0001",
                  name: "Masala Dosa",
                  quantity: itemCount,
                  lineSubtotalInr: totalInr,
                },
              ],
            },
          },
        };
      }
      if (name === "search_restaurants") {
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            pagination: { total: 1, hasMore: false },
            results: [
              {
                id: "R002",
                name: "Green Leaf 2",
                cuisine: "South Indian",
                rating: 4.5,
                isOpen: true,
                matchingDishCount: 1,
                sampleMatchingDishes: [
                  {
                    id: "D0010",
                    name: "Plain Dosa",
                    vegType: "veg",
                    jainFriendly: false,
                    spiceLevel: 1,
                    priceInr: 180,
                    prepMinutes: 12,
                    rating: 4.5,
                    eta: { etaMinutes: 22 },
                    declaredAllergens: [],
                    orderable: true,
                  },
                ],
              },
            ],
            noMatch: null,
            alternatives: [],
          },
        };
      }
      if (name === "place_order") {
        throw new Error("place_order must NEVER be called automatically!");
      }
      throw new Error(`Unexpected tool call: ${name}`);
    },
    close: async () => {},
  };
}

function captureLogs(): { destination: Writable; readAll: () => string } {
  const chunks: string[] = [];
  const destination = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString("utf8"));
      cb();
    },
  });
  return {
    destination,
    readAll: () => chunks.join(""),
  };
}

describe("Task 1 — Deterministic PREVIEW_ORDER & duplicate approval prevention", () => {
  it.each([
    "preview my order",
    "review my order",
    "please preview my order",
    "checkout preview",
    "show my order summary",
    "mera order dikhao",
    "Please preview my order.",
  ])("accepts unambiguous preview phrase: %s", (phrase) => {
    expect(isExplicitPreviewOrderMessage(phrase)).toBe(true);
  });

  it.each([
    "preview my order if it is under 300",
    "don't preview my order",
    "preview my order and add naan",
    "preview my order?",
    "preview and auto-confirm my order",
    "preview my order but swap the paneer",
    "not now, preview later",
  ])("rejects conditional, negated, question, or combined preview phrase: %s", (phrase) => {
    expect(isExplicitPreviewOrderMessage(phrase)).toBe(false);
  });

  it("calls MCP preview_order with 0 Gemini calls and never places an order", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const getModel = vi.fn(() => {
      throw new Error("Gemini must not be called for PREVIEW_ORDER");
    });
    const orchestrator = createAgentOrchestrator({
      getModel,
      modelId: "gemini-3.6-flash",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile({ defaultBudgetInr: 500 }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcpSession({ calls, cartTotalInr: 280, cartItemCount: 1 }),
    });

    const res = await orchestrator.chat({
      userId: "u-preview-1",
      message: "Please preview my order.",
    });

    expect(getModel).not.toHaveBeenCalled();
    expect(calls.map((c) => c.name)).toEqual(["view_cart", "preview_order"]);
    expect(res.status).toBe("approval_required");
    expect(res.approvalState).toBe("AWAITING_ORDER_APPROVAL");
    expect(res.pendingApproval?.totalInr).toBe(280);
    expect(res.usage.routingDecision).toBe("deterministic_fast_path");
    expect(res.usage.modelStepCount).toBe(0);
    expect(res.message).not.toContain("conf-secret-12345");
    expect(res.message.toLowerCase()).toContain("no order has been placed");
  });

  it("flags high-value >INR 2000 second confirmation round during deterministic preview", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const orchestrator = createAgentOrchestrator({
      getModel: vi.fn(() => {
        throw new Error("Gemini must not be called");
      }),
      modelId: "gemini-3.6-flash",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile({ defaultBudgetInr: 3000 }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcpSession({ calls, cartTotalInr: 2450, cartItemCount: 3 }),
    });

    const res = await orchestrator.chat({
      userId: "u-preview-hv",
      message: "checkout preview",
    });

    expect(res.status).toBe("approval_required");
    expect(res.pendingApproval?.requiresHighValueConfirmation).toBe(true);
    expect(res.message).toContain("2,000");
  });

  it("handles empty cart preview truthfully with 0 Gemini calls and no preview_order call", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const getModel = vi.fn(() => {
      throw new Error("Gemini must not be called");
    });
    const orchestrator = createAgentOrchestrator({
      getModel,
      modelId: "gemini-3.6-flash",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile(),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcpSession({ calls, cartItemCount: 0, cartTotalInr: 0 }),
    });

    const res = await orchestrator.chat({
      userId: "u-preview-empty",
      message: "review my order",
    });

    expect(getModel).not.toHaveBeenCalled();
    expect(calls.map((c) => c.name)).toEqual(["view_cart"]);
    expect(res.status).toBe("completed");
    expect(res.pendingApproval).toBeNull();
    expect(res.message.toLowerCase()).toContain("empty");
  });

  it("prevents duplicate orders when user repeats affirmative after ORDER_PLACED", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const repo = createInMemoryConversationStore();
    const conv = await repo.loadOrCreateForTurn("u-dup-1");
    await repo.commitTurn({
      userId: "u-dup-1",
      conversationId: conv.id,
      userMessage: "confirm",
      assistantMessage: "Order placed!",
      assistantMetadata: {},
      nextApprovalState: "ORDER_PLACED",
      nextPendingApproval: null,
      nextRecommendations: [],
      nextLastOrderId: "ORD-999",
      nextActiveContext: {},
      turnNumber: 1,
    });

    const getModel = vi.fn(() => {
      throw new Error("Gemini must not be called");
    });
    const orchestrator = createAgentOrchestrator({
      getModel,
      modelId: "gemini-3.6-flash",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile(),
      conversationRepo: repo,
      mcpClientFactory: async () => makeMcpSession({ calls, cartItemCount: 0, cartTotalInr: 0 }),
    });

    const res = await orchestrator.chat({
      userId: "u-dup-1",
      conversationId: conv.id,
      message: "yes confirm",
    });

    expect(getModel).not.toHaveBeenCalled();
    expect(calls.map((c) => c.name)).toEqual(["view_cart"]);
    expect(res.approvalState).toBe("ORDER_PLACED");
    expect(res.message).toContain("ORD-999");
    expect(res.message.toLowerCase()).toContain("no duplicate order");
  });
});

describe("Task 2 — Meal-occasion modifiers & subjective modifier preservation", () => {
  it.each([
    [
      "a vegetarian dinner without dairy under 350",
      {
        diet: "veg",
        allergens: ["dairy"],
        maxPriceInr: 349,
        maxTotalInr: 350,
        strictMaxTotal: true,
      },
    ],
    [
      "Jain lunch under 400",
      {
        diet: "jain",
        jainFriendly: true,
        maxPriceInr: 399,
        maxTotalInr: 400,
        strictMaxTotal: true,
      },
    ],
    [
      "spicy vegetarian breakfast under 250",
      { diet: "veg", minSpice: 3, maxPriceInr: 249, maxTotalInr: 250, strictMaxTotal: true },
    ],
    ["gluten-free vegetarian dinner", { diet: "veg", allergens: ["gluten"] }],
    ["Chinese food without soy", { cuisine: "Chinese", allergens: ["soy"] }],
    [
      "vegetarian evening snack at most 200",
      { diet: "veg", maxPriceInr: 200, maxTotalInr: 200, strictMaxTotal: false },
    ],
  ])("routes concrete meal-occasion search cleanly: %s", (message, expectedPrefs) => {
    const result = assessHighConfidenceSearchIntent(message);
    expect(result.highConfidence).toBe(true);
    expect(result.preferences).toEqual(expectedPrefs);
  });

  it.each([
    "dinner",
    "lunch",
    "breakfast",
    "evening snack",
    "get me a light jain lunch",
    "something light for dinner",
    "comforting vegetarian dinner",
    "nutritious breakfast under 300",
    "high protein lunch under 400",
  ])("keeps standalone meal occasions and subjective modifiers on Gemini: %s", (message) => {
    const result = assessHighConfidenceSearchIntent(message);
    expect(result.highConfidence).toBe(false);
  });
});

describe("Task 3 — Gemini daily quota cooldown & classification", () => {
  it("distinguishes daily QUOTA_EXHAUSTED from RPM RATE_LIMITED and 503 PROVIDER_UNAVAILABLE", () => {
    const dailyErr = classifyProviderError(
      {
        statusCode: 429,
        message: "You exceeded your current quota.",
        responseBody: JSON.stringify({
          error: {
            status: "RESOURCE_EXHAUSTED",
            message:
              "Quota exceeded for metric: generate_content_free_tier_requests, limit: 20, per day",
            details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "420s" }],
          },
        }),
      },
      "gemini-3.6-flash",
    );
    expect(dailyErr.code).toBe("QUOTA_EXHAUSTED");
    expect(dailyErr.retryAfterSeconds).toBe(420);

    const rpmErr = classifyProviderError(
      { statusCode: 429, message: "Rate limit exceeded: requests per minute (RPM)" },
      "gemini-3.6-flash",
    );
    expect(rpmErr.code).toBe("RATE_LIMITED");

    const outageErr = classifyProviderError(
      { statusCode: 503, message: "Service unavailable" },
      "gemini-3.6-flash",
    );
    expect(outageErr.code).toBe("PROVIDER_UNAVAILABLE");

    const guard = createProviderQuotaGuard();
    guard.recordError(rpmErr);
    expect(guard.getActiveCooldown()).toBeNull();
    guard.recordError(outageErr);
    expect(guard.getActiveCooldown()).toBeNull();
    guard.recordError(dailyErr);
    expect(guard.getActiveCooldown()?.retryAfterSeconds).toBe(420);
  });

  it("skips repeated Gemini calls during cooldown, keeps deterministic paths working, and auto-recovers after expiry", async () => {
    let fakeNow = 1_000_000;
    const quotaGuard: ProviderQuotaGuard = createProviderQuotaGuard({
      defaultCooldownMs: 60_000,
      now: () => fakeNow,
    });
    let llmInvocations = 0;
    let shouldFailQuota = true;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        llmInvocations += 1;
        if (shouldFailQuota) {
          const err = Object.assign(new Error("Quota exceeded for daily limit"), {
            statusCode: 429,
            responseHeaders: { "retry-after": "60" },
          });
          throw err;
        }
        return {
          stream: convertArrayToReadableStream([
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Here is something comforting for dinner!" },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "STOP" },
              usage: makeUsage(),
            },
          ]),
        };
      },
    });

    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const orchestrator = createAgentOrchestrator({
      getModel: () => model,
      modelId: "gemini-3.6-flash",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile(),
      conversationRepo: createInMemoryConversationStore(),
      quotaGuard,
      mcpClientFactory: async () => makeMcpSession({ calls }),
    });

    // 1. First unresolved semantic call hits daily quota -> trips cooldown
    const first = await orchestrator.chat({
      userId: "u-q1",
      message: "comforting food for a rainy evening",
    });
    expect(first.status).toBe("rate_limited");
    expect(first.errorDiagnostic?.code).toBe("QUOTA_EXHAUSTED");
    expect(llmInvocations).toBe(1);

    // 2. Second unresolved semantic call during cooldown skips Gemini completely
    const second = await orchestrator.chat({
      userId: "u-q1",
      message: "high protein nutritious dinner please",
    });
    expect(second.status).toBe("rate_limited");
    expect(second.errorDiagnostic?.category).toBe("quota_cooldown");
    expect(llmInvocations).toBe(1);

    // 3. Deterministic search and PREVIEW_ORDER STILL work during cooldown
    const detSearch = await orchestrator.chat({
      userId: "u-q1",
      message: "vegetarian dinner without dairy under 350",
    });
    expect(detSearch.status).toBe("completed");
    expect(detSearch.usage.routingDecision).toBe("high_confidence_search");
    expect(llmInvocations).toBe(1);

    const detPreview = await orchestrator.chat({
      userId: "u-q1",
      message: "preview my order",
    });
    expect(detPreview.status).toBe("approval_required");
    expect(llmInvocations).toBe(1);

    // 4. After cooldown expires, provider calls resume automatically
    shouldFailQuota = false;
    fakeNow += 61_000;
    const recovered = await orchestrator.chat({
      userId: "u-q2",
      message: "comforting food for a rainy evening",
    });
    expect(recovered.status).toBe("completed");
    expect(llmInvocations).toBe(2);
  });
});

describe("Task 5 & 6 — Railway env defaults, trust proxy & sanitized structured logging", () => {
  it("auto-derives loopback MCP_SERVER_URL from PORT and rejects literal ${PORT}", () => {
    const prodEnv = parseEnv({
      NODE_ENV: "production",
      PORT: "8080",
      WEB_ORIGIN: "https://twiggy.vercel.app",
    });
    expect(prodEnv.MCP_SERVER_URL).toBe("http://127.0.0.1:8080/mcp");
    expect(prodEnv.TRUST_PROXY_HOPS).toBe(1);

    const devEnv = parseEnv({ NODE_ENV: "development", PORT: "4000" });
    expect(devEnv.MCP_SERVER_URL).toBe("http://127.0.0.1:4000/mcp");
    expect(devEnv.TRUST_PROXY_HOPS).toBe(0);

    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        PORT: "8080",
        MCP_SERVER_URL: "http://127.0.0.1:${PORT}/mcp",
      }),
    ).toThrow(/unexpanded/i);
  });

  it("isolates IP rate-limit buckets per X-Forwarded-For when TRUST_PROXY_HOPS=1", async () => {
    const env = parseEnv({
      NODE_ENV: "production",
      PORT: "8080",
      LOG_LEVEL: "silent",
      TRUST_PROXY_HOPS: "1",
      EVAL_TOKEN_RATE_LIMIT_PER_MIN: "10",
      WEB_ORIGIN: "https://twiggy.vercel.app",
    });
    const app = createApp({
      env,
      evalTokenService: {
        issueEvalToken: async () => "tok-opaque-test",
        verifyBearerToken: async () => null,
      } as unknown as Parameters<typeof createApp>[0]["evalTokenService"],
    });

    const payload = { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 };
    for (let i = 0; i < 10; i++) {
      const r = await request(app)
        .post("/api/eval/token")
        .set("X-Forwarded-For", "203.0.113.10")
        .send(payload);
      expect(r.status).toBe(201);
    }
    const blocked = await request(app)
      .post("/api/eval/token")
      .set("X-Forwarded-For", "203.0.113.10")
      .send(payload);
    expect(blocked.status).toBe(429);

    // Distinct real client IP behind same Railway proxy is NOT blocked
    const otherClient = await request(app)
      .post("/api/eval/token")
      .set("X-Forwarded-For", "203.0.113.20")
      .send(payload);
    expect(otherClient.status).toBe(201);
  });

  it("never leaks secrets, prompts, or raw AI SDK payloads in logs (error handler + stream onError)", async () => {
    const { destination, readAll } = captureLogs();
    const logger = createLogger("info", false, destination);

    const leakedSecret = "AIzaSySecretKey1234567890abcdef";
    const leakedBearer = "Bearer super-secret-bearer-token";
    const leakedInternal = "tgimcp_internal_token_9999";
    const leakedDb = "postgresql://user:pass@ep-secret.neon.tech/neondb?sslmode=require";
    const leakedPrompt = "TOP_SECRET_USER_PROMPT_DO_NOT_LOG";
    const leakedConfId = "conf-secret-xyz-999";

    const fakeApiErr = Object.assign(
      new Error(`Failed with ${leakedSecret} ${leakedBearer} ${leakedInternal} ${leakedDb}`),
      {
        name: "APICallError",
        statusCode: 500,
        requestBodyValues: {
          systemInstruction: { parts: [{ text: "SECRET_SYSTEM_PROMPT" }] },
          contents: [{ parts: [{ text: leakedPrompt }] }],
        },
        responseBody: `{"error":{"message":"bad ${leakedSecret}"}}`,
        confirmationId: leakedConfId,
      },
    );

    // 1. Direct error sanitizer + logger
    logger.error({ err: fakeApiErr, requestBodyValues: { prompt: leakedPrompt } }, "test");
    expect(sanitizeErrorForLog(fakeApiErr)).not.toHaveProperty("requestBodyValues");
    expect(sanitizeErrorForLog(fakeApiErr)).not.toHaveProperty("responseBody");

    // 2. Express error handler (non-production mode)
    const handler = createErrorHandler(logger, false);
    const resMock = {
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    };
    handler(
      fakeApiErr,
      { method: "POST", path: "/api/agent/chat" } as Parameters<typeof handler>[1],
      resMock as unknown as Parameters<typeof handler>[2],
      () => {},
    );

    // 3. Agent streamText({ onError })
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: convertArrayToReadableStream([{ type: "error", error: fakeApiErr }]),
      }),
    });
    const orchestrator = createAgentOrchestrator({
      getModel: () => model,
      modelId: "gemini-3.6-flash",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile(),
      conversationRepo: createInMemoryConversationStore(),
      logger,
      mcpClientFactory: async () => makeMcpSession({ calls: [] }),
    });
    await orchestrator.chat({
      userId: "u-log-1",
      message: `comforting meal ${leakedPrompt}`,
    });

    const combined = readAll();
    expect(combined).not.toContain(leakedSecret);
    expect(combined).not.toContain("super-secret-bearer-token");
    expect(combined).not.toContain(leakedInternal);
    expect(combined).not.toContain("ep-secret.neon.tech");
    expect(combined).not.toContain(leakedPrompt);
    expect(combined).not.toContain("SECRET_SYSTEM_PROMPT");
    expect(combined).not.toContain(leakedConfId);
    expect(combined).toContain("[REDACTED");
  });
});
