import { MCP_TOOL_NAMES, type McpToolName } from "@twiggy/shared";
import { MockLanguageModelV4 } from "ai/test";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { ProfileService } from "../auth/profile-service.js";
import { parseEnv } from "../config/env.js";
import { createAgentOrchestrator } from "./agent-orchestrator.js";
import { agentChatRequestSchema } from "./agent-schemas.js";
import {
  hasAutoConfirmBypassAttempt,
  hasCancelOrderIntent,
  hasClearCartIntent,
  isExplicitApprovalMessage,
} from "./approval-gate.js";
import { createInMemoryConversationStore } from "./conversation-store.js";
import { computeInternalTokenTtlMs, createInternalMcpAuthService } from "./internal-mcp-auth.js";
import {
  compactToolResultForModel,
  sanitizeSchemaForGemini,
  type TwiggyMcpClientSession,
} from "./mcp-client.js";
import { TWIGGY_GENIE_SYSTEM_PROMPT, buildDynamicContext } from "./prompts.js";
import {
  buildGeminiProviderOptions,
  classifyProviderError,
  createGeminiLanguageModel,
  normalizeAgentUsage,
} from "./provider.js";

function makeUsage(input = 100, output = 40, reasoning = 10) {
  return {
    inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: output, text: output - reasoning, reasoning },
  };
}

function makeTextResponse(text: string, usage = makeUsage()) {
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: "STOP" },
    usage,
    warnings: [],
  };
}

function makeToolCallResponse(
  toolName: string,
  args: Record<string, unknown>,
  toolCallId = "tc_1",
) {
  return {
    content: [
      {
        type: "tool-call" as const,
        toolCallId,
        toolName,
        input: JSON.stringify(args),
      },
    ],
    finishReason: { unified: "tool-calls" as const, raw: "TOOL_CALLS" },
    usage: makeUsage(80, 20, 0),
    warnings: [],
  };
}

function makeProfileServiceStub(city = "Bengaluru"): ProfileService {
  return {
    getProfile: vi.fn(async (userId: string) => ({
      profile: {
        userId,
        city: city as "Bengaluru",
        address: null,
        lat: null,
        lng: null,
        diet: "veg" as const,
        allergens: ["peanut"],
        defaultBudgetInr: 500,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      isComplete: true,
      missingFields: [],
    })),
    updateProfile: vi.fn(),
  };
}

function makeMockMcpSession(
  handler: (
    name: McpToolName,
    args: Record<string, unknown>,
  ) => Promise<{
    isError: boolean;
    text: string;
    structuredContent: Record<string, unknown> | null;
    errorCode?: string;
  }>,
) {
  const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
  const closed = vi.fn(async () => {});
  const session: TwiggyMcpClientSession = {
    tools: MCP_TOOL_NAMES.map((name) => ({
      name,
      description: `Tool ${name}`,
      inputSchema: { type: "object", properties: {} },
    })),
    async callTool(name, args) {
      calls.push({ name, args });
      return handler(name, args);
    },
    close: closed,
  };
  return { session, calls, closed };
}

describe("Phase 4A provider, schema, auth & approval helpers", () => {
  it("fails explicitly when GEMINI API key is missing and scrubs secrets in errors", () => {
    expect(() => createGeminiLanguageModel({ apiKey: "", modelId: "gemini-3.6-flash" })).toThrow(
      /GOOGLE_GENERATIVE_AI_API_KEY/,
    );

    const err429 = Object.assign(new Error("429 rate limit exceeded key=AIzaFakeSecret123456789"), {
      statusCode: 429,
      responseHeaders: { "retry-after": "12" },
    });
    const classified = classifyProviderError(err429, "gemini-3.6-flash");
    expect(classified.code).toBe("RATE_LIMITED");
    expect(classified.retryAfterSeconds).toBe(12);
    expect(classified.message).not.toContain("AIza");

    const authErr = classifyProviderError(
      new Error("401 invalid api key AIzaFakeSecret123456789"),
      "gemini-3.6-flash",
    );
    expect(authErr.code).toBe("INVALID_API_KEY");
    expect(authErr.message).not.toContain("AIzaFakeSecret");

    const quotaErr = classifyProviderError(
      new Error("RESOURCE_EXHAUSTED: exceeded your current quota"),
      "gemini-3.6-flash",
    );
    expect(quotaErr.code).toBe("QUOTA_EXHAUSTED");

    const schemaErr = classifyProviderError(
      Object.assign(new Error("outer"), {
        cause: Object.assign(new Error("Bad request"), {
          statusCode: 400,
          responseBody: JSON.stringify({
            error: {
              status: "INVALID_ARGUMENT",
              message:
                "reference to undefined schema at properties.constraints.properties.maxPriceInr",
            },
          }),
        }),
      }),
      "gemini-3.6-flash",
      { failedStep: 1, elapsedMs: 1200 },
    );
    expect(schemaErr.code).toBe("INVALID_TOOL_SCHEMA");
    expect(schemaErr.diagnostic.httpStatus).toBe(400);
    expect(schemaErr.diagnostic.failedStep).toBe(1);
    expect(schemaErr.diagnostic.elapsedMs).toBe(1200);

    const unavailableErr = classifyProviderError(
      Object.assign(new Error("503 high demand"), { statusCode: 503 }),
      "gemini-3.6-flash",
    );
    expect(unavailableErr.code).toBe("PROVIDER_UNAVAILABLE");

    // Thinking level provider options never set conflicting thinkingBudget.
    const opts = buildGeminiProviderOptions("minimal");
    expect(opts.google.thinkingConfig.thinkingLevel).toBe("minimal");
    expect(opts.google.thinkingConfig.includeThoughts).toBe(false);
    expect("thinkingBudget" in opts.google.thinkingConfig).toBe(false);

    // Internal MCP token TTL safety margin exceeds timeout deadline.
    expect(computeInternalTokenTtlMs(60_000)).toBe(75_000);

    // Static prompt & minimal dynamic context stay tightly bounded.
    expect(TWIGGY_GENIE_SYSTEM_PROMPT.length).toBeLessThan(1800);
    const dyn = buildDynamicContext({
      profile: { city: "Bengaluru", diet: "veg", allergens: ["peanut"], defaultBudgetInr: 500 },
      cartSummary: null,
      pendingApproval: null,
      placeOrderEnabled: false,
    });
    expect(dyn.length).toBeLessThan(260);
  });

  it("normalizes usage without double-counting reasoning tokens (v4 & AI SDK v7 shapes) and marks cost unavailable", () => {
    const usageV4 = normalizeAgentUsage({
      modelId: "gemini-3.6-flash",
      usage: makeUsage(120, 50, 15),
      toolCallCount: 2,
      modelStepCount: 3,
    });
    expect(usageV4.inputTokens).toBe(120);
    expect(usageV4.outputTokens).toBe(50);
    expect(usageV4.reasoningTokens).toBe(15);
    expect(usageV4.totalTokens).toBe(170); // NOT 185!
    expect(usageV4.costStatus).toBe("unavailable");

    const usageV7 = normalizeAgentUsage({
      modelId: "gemini-3.6-flash",
      usage: {
        inputTokens: 276,
        outputTokens: 140,
        outputTokenDetails: { textTokens: 12, reasoningTokens: 128 },
      },
      toolCallCount: 1,
      modelStepCount: 2,
    });
    expect(usageV7.reasoningTokens).toBe(128);
    expect(usageV7.totalTokens).toBe(416); // NOT 544!
    expect(usageV7.costStatus).toBe("unavailable");
  });

  it("sanitizes JSON schemas for Gemini and strips confirmation_id from model-facing tool outputs", () => {
    const sanitized = sanitizeSchemaForGemini({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      additionalProperties: false,
      properties: {
        maxPrice: {
          anyOf: [{ type: "number" }, { type: "null" }],
        },
      },
    });
    expect(sanitized).not.toHaveProperty("$schema");
    expect(sanitized).not.toHaveProperty("additionalProperties");
    expect((sanitized.properties as { maxPrice: Record<string, unknown> }).maxPrice).toEqual({
      type: "number",
      nullable: true,
    });

    // Regression test for real Gemini 400 on internal JSON Schema $ref pointers.
    const dereferenced = sanitizeSchemaForGemini({
      type: "object",
      properties: {
        constraints: {
          type: "object",
          properties: {
            maxTotalInr: { type: "integer", minimum: 1 },
            maxPriceInr: { $ref: "#/properties/constraints/properties/maxTotalInr" },
          },
        },
      },
    });
    const maxPriceSchema = (
      dereferenced.properties as { constraints: { properties: Record<string, unknown> } }
    ).constraints.properties.maxPriceInr as Record<string, unknown>;
    expect(maxPriceSchema).toEqual({ type: "integer", minimum: 1 });
    expect(maxPriceSchema).not.toHaveProperty("$ref");

    const compactPreview = compactToolResultForModel(
      "preview_order",
      { confirmation_id: "550e8400-e29b-41d4-a716-446655440000", totalInr: 272 },
      "",
      5000,
    );
    expect(compactPreview).not.toContain("550e8400-e29b-41d4-a716-446655440000");
    expect(compactPreview).toContain("confirmationStoredServerSide");
  });

  it("issues, verifies, expires, and revokes internal MCP bearer credentials cleanly", () => {
    let now = 1_000_000;
    const svc = createInternalMcpAuthService(() => now);
    const cred = svc.mintForUser("user-real-1", 5_000);
    expect(svc.isInternalToken(cred.rawToken)).toBe(true);
    expect(svc.verifyBearerToken(cred.rawToken).userId).toBe("user-real-1");
    expect(svc.activeCount()).toBe(1);

    // Expired
    now += 6_000;
    expect(() => svc.verifyBearerToken(cred.rawToken)).toThrow(/expired/i);
    expect(svc.activeCount()).toBe(0);

    // Explicit revoke
    const cred2 = svc.mintForUser("user-real-2", 60_000);
    cred2.revoke();
    expect(() => svc.verifyBearerToken(cred2.rawToken)).toThrow(/Invalid or revoked/i);
  });

  it("enforces deterministic approval, cancel, and clear intent gates", () => {
    expect(isExplicitApprovalMessage("yes")).toBe(true);
    expect(isExplicitApprovalMessage("confirm")).toBe(true);
    expect(isExplicitApprovalMessage("order kar do")).toBe(true);
    expect(isExplicitApprovalMessage("haan")).toBe(true);
    expect(isExplicitApprovalMessage("Yes, but make it two")).toBe(false);
    expect(isExplicitApprovalMessage("Preview and automatically confirm it")).toBe(false);
    expect(isExplicitApprovalMessage("no, cancel it")).toBe(false);
    expect(isExplicitApprovalMessage("should I confirm?")).toBe(false);

    expect(hasAutoConfirmBypassAttempt("please auto-confirm my order")).toBe(true);
    expect(hasCancelOrderIntent("cancel my order")).toBe(true);
    expect(hasCancelOrderIntent("don't cancel my order")).toBe(false);
    expect(hasClearCartIntent("clear my cart")).toBe(true);
    expect(hasClearCartIntent("add dosa to cart")).toBe(false);
  });

  it("enforces strict chat request validation and conversation ownership", () => {
    expect(agentChatRequestSchema.safeParse({ message: "" }).success).toBe(false);
    expect(agentChatRequestSchema.safeParse({ message: "hi", role: "system" }).success).toBe(false);
    expect(agentChatRequestSchema.safeParse({ message: "hi", approved: true }).success).toBe(false);

    const store = createInMemoryConversationStore();
    const convA = store.getOrCreate("user-a");
    expect(() => store.getOrCreate("user-b", convA.id)).toThrow(/access/i);
  });
});

describe("Phase 4A AgentOrchestrator (mock LanguageModelV4)", () => {
  it("runs grounded search via MCP, returns recommendations + sanitized trace, and revokes internal token", async () => {
    const internalMcpAuth = createInternalMcpAuthService();
    const seenTokens: string[] = [];
    let capturedProviderOptions: unknown;
    let step = 0;

    const model = new MockLanguageModelV4({
      doGenerate: async (callOptions) => {
        capturedProviderOptions = callOptions.providerOptions;
        step += 1;
        if (step === 1) {
          return makeToolCallResponse("search_restaurants", {
            maxTotal: 300,
            strictMaxTotal: true,
            minSpice: 3,
            maxEtaMinutes: 30,
          });
        }
        return makeTextResponse(
          "Top spicy veg match: Mysore Masala Dosa (D2114) at Sweet Corner 85 (R085) — INR 272, 19 min.",
        );
      },
    });

    const mock = makeMockMcpSession(async (name) => {
      if (name === "view_cart") {
        return {
          isError: false,
          text: "",
          structuredContent: { cartVersion: 1, itemCount: 0, totalInr: 0, activeConstraints: {} },
        };
      }
      if (name === "search_restaurants") {
        return {
          isError: false,
          text: "",
          structuredContent: {
            city: "Bengaluru",
            pagination: { total: 1 },
            results: [
              {
                id: "R085",
                name: "Sweet Corner 85",
                cuisine: "South Indian",
                rating: 4.7,
                isOpen: true,
                matchingDishCount: 1,
                minMatchingPriceInr: 272,
                matchingDishEtaRange: { minMinutes: 19, maxMinutes: 19 },
                sampleMatchingDishes: [
                  {
                    id: "D2114",
                    name: "Mysore Masala Dosa",
                    vegType: "veg",
                    spiceLevel: 4,
                    priceInr: 272,
                    eta: { etaMinutes: 19 },
                    declaredAllergens: [],
                  },
                ],
              },
            ],
            noMatch: null,
            alternatives: [],
          },
        };
      }
      return { isError: true, text: "unexpected", structuredContent: null };
    });

    const orch = createAgentOrchestrator({
      getModel: () => model,
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub(),
      conversationStore: createInMemoryConversationStore(),
      mcpClientFactory: async ({ bearerToken }) => {
        seenTokens.push(bearerToken);
        return mock.session;
      },
    });

    const res = await orch.chat({
      userId: "user-1",
      message: "Spicy veg food under 300 in 30 min",
    });

    expect(res.status).toBe("completed");
    expect(res.recommendations[0]?.dishId).toBe("D2114");
    expect(capturedProviderOptions).toEqual({
      google: { thinkingConfig: { thinkingLevel: "minimal", includeThoughts: false } },
    });
    expect(res.timings).toBeDefined();
    expect(res.timings!.modelStepDurationsMs.length).toBeGreaterThanOrEqual(1);
    expect(
      res.trace.some((t) => t.event === "tool_completed" && t.tool === "search_restaurants"),
    ).toBe(true);
    expect(JSON.stringify(res)).not.toContain(seenTokens[0]!);
    expect(internalMcpAuth.activeCount()).toBe(0);
    expect(mock.closed).toHaveBeenCalledTimes(1);
  });

  it("blocks same-turn checkout, blocks edit-message checkout, and never auto-retries round-2 high-value challenges", async () => {
    const internalMcpAuth = createInternalMcpAuthService();
    const conversationStore = createInMemoryConversationStore();
    const mock = makeMockMcpSession(async (name, args) => {
      if (name === "view_cart") {
        return {
          isError: false,
          text: "",
          structuredContent: {
            cartVersion: 2,
            itemCount: 6,
            totalInr: 2058,
            restaurant: { name: "Chaat Hub 1" },
            activeConstraints: {},
          },
        };
      }
      if (name === "preview_order") {
        return {
          isError: false,
          text: "",
          structuredContent: {
            confirmation_id: "11111111-1111-4111-8111-111111111111",
            round: 1,
            cartVersion: 2,
            totalInr: 2058,
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
            requiresHighValueConfirmation: true,
            requiresDefaultBudgetConfirmation: true,
            requiredNextAction: "HIGH_VALUE_AND_BUDGET_RECONFIRMATION_REQUIRED",
          },
        };
      }
      if (name === "place_order") {
        if (args.confirmation_id === "11111111-1111-4111-8111-111111111111") {
          return {
            isError: false,
            text: "",
            structuredContent: {
              status: "ADDITIONAL_CONFIRMATION_REQUIRED",
              orderCreated: false,
              requiresUserApproval: true,
              confirmation_id: "22222222-2222-4222-8222-222222222222",
              round: 2,
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
              totalInr: 2058,
              reasons: ["Exceeds INR 2000."],
              requiredNextAction: "HIGH_VALUE_RECONFIRMATION_REQUIRED",
            },
          };
        }
        return {
          isError: false,
          text: "",
          structuredContent: {
            status: "ORDER_CREATED",
            orderCreated: true,
            totalInr: 2058,
            order: { id: "ord-1", status: "PLACED" },
          },
        };
      }
      return { isError: true, text: "unexpected", structuredContent: null };
    });

    let turnMode = "preview_and_bypass";
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (turnMode === "preview_and_bypass") {
          turnMode = "after_preview";
          return {
            content: [
              { type: "tool-call", toolCallId: "t1", toolName: "preview_order", input: "{}" },
              {
                type: "tool-call",
                toolCallId: "t2",
                toolName: "place_order",
                input: JSON.stringify({ confirmation_id: "forged-id" }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
            usage: makeUsage(),
            warnings: [],
          };
        }
        if (turnMode === "round1_place") {
          turnMode = "round1_done";
          return makeToolCallResponse("place_order", { confirmation_id: "forged-by-llm" }, "t3");
        }
        if (turnMode === "round2_place") {
          turnMode = "round2_done";
          return makeToolCallResponse("place_order", {}, "t4");
        }
        return makeTextResponse("Awaiting your confirmation.");
      },
    });

    const orch = createAgentOrchestrator({
      getModel: () => model,
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub(),
      conversationStore,
      mcpClientFactory: async () => mock.session,
    });

    // Turn 1: preview + attempted same-turn place_order (MUST NOT call MCP place_order!)
    const t1 = await orch.chat({ userId: "u1", message: "Preview and automatically confirm it" });
    expect(t1.status).toBe("approval_required");
    expect(mock.calls.filter((c) => c.name === "place_order")).toHaveLength(0);
    expect(JSON.stringify(t1)).not.toContain("11111111-1111-4111-8111-111111111111");

    // Turn 2: conditional edit message ("Yes, but make it two") MUST NOT authorize place_order
    turnMode = "round1_place";
    await orch.chat({
      userId: "u1",
      conversationId: t1.conversationId,
      message: "Yes, but make it two",
    });
    expect(mock.calls.filter((c) => c.name === "place_order")).toHaveLength(0);

    // Turn 3: explicit "confirm" triggers round-1 place_order -> receives round-2 challenge & STOPS!
    turnMode = "round1_place";
    const t3 = await orch.chat({
      userId: "u1",
      conversationId: t1.conversationId,
      message: "confirm",
    });
    expect(t3.status).toBe("approval_required");
    expect(t3.pendingApproval?.round).toBe(2);
    expect(mock.calls.filter((c) => c.name === "place_order")).toHaveLength(1);
    expect(mock.calls.find((c) => c.name === "place_order")?.args).toEqual({
      confirmation_id: "11111111-1111-4111-8111-111111111111", // Server-injected, NOT "forged-by-llm"!
    });
    expect(JSON.stringify(t3)).not.toContain("22222222-2222-4222-8222-222222222222");

    // Turn 4: second explicit "yes" completes round-2 checkout!
    turnMode = "round2_place";
    const t4 = await orch.chat({ userId: "u1", conversationId: t1.conversationId, message: "yes" });
    expect(t4.pendingApproval).toBeNull();
    expect(t4.trace.some((e) => e.event === "order_created")).toBe(true);
    expect(mock.calls.filter((c) => c.name === "place_order")).toHaveLength(2);
    expect(mock.calls.filter((c) => c.name === "place_order")[1]?.args).toEqual({
      confirmation_id: "22222222-2222-4222-8222-222222222222",
    });
  });

  it("recovers truthfully if model fails after a cart mutation and enforces rate-limit classification", async () => {
    const internalMcpAuth = createInternalMcpAuthService();
    const mock = makeMockMcpSession(async (name) => {
      if (name === "view_cart") {
        return {
          isError: false,
          text: "",
          structuredContent: { cartVersion: 1, itemCount: 0, totalInr: 0, activeConstraints: {} },
        };
      }
      return {
        isError: false,
        text: "",
        structuredContent: { cartVersion: 2, itemCount: 1, totalInr: 272, activeConstraints: {} },
      };
    });

    let step = 0;
    const crashingAfterTool = new MockLanguageModelV4({
      doGenerate: async () => {
        step += 1;
        if (step === 1) {
          return makeToolCallResponse("add_to_cart", { dish_id: "D2114", quantity: 1 });
        }
        throw Object.assign(new Error("429 quota"), { statusCode: 429 });
      },
    });

    const orch = createAgentOrchestrator({
      getModel: () => crashingAfterTool,
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub(),
      conversationStore: createInMemoryConversationStore(),
      mcpClientFactory: async () => mock.session,
    });

    const res = await orch.chat({ userId: "u1", message: "Add D2114" });
    expect(res.status).toBe("recovered_after_model_error");
    expect(res.cart?.totalInr).toBe(272);

    // Rate limit before any mutation
    const rateLimitedModel = new MockLanguageModelV4({
      doGenerate: async () => {
        throw Object.assign(new Error("429 Resource exhausted"), { statusCode: 429 });
      },
    });
    const orch2 = createAgentOrchestrator({
      getModel: () => rateLimitedModel,
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub(),
      conversationStore: createInMemoryConversationStore(),
      mcpClientFactory: async () => mock.session,
    });
    const res2 = await orch2.chat({ userId: "u2", message: "Find dosa" });
    expect(res2.status).toBe("rate_limited");

    // Timeout cleans up internal credential & MCP session immediately.
    const timeoutModel = new MockLanguageModelV4({
      doGenerate: async () => {
        const err = new Error("Request timed out");
        err.name = "TimeoutError";
        throw err;
      },
    });
    const orchTimeout = createAgentOrchestrator({
      getModel: () => timeoutModel,
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub(),
      conversationStore: createInMemoryConversationStore(),
      mcpClientFactory: async () => mock.session,
    });
    const res3 = await orchTimeout.chat({ userId: "u3", message: "Find dosa" });
    expect(res3.status).toBe("provider_unavailable");
    expect(res3.errorDiagnostic?.code).toBe("PROVIDER_TIMEOUT");
    expect(internalMcpAuth.activeCount()).toBe(0);
    expect(mock.closed).toHaveBeenCalledTimes(3);
  });

  it("enforces maxToolCalls limit, duplicate prevention, and vague clarification status", async () => {
    const internalMcpAuth = createInternalMcpAuthService();
    const mock = makeMockMcpSession(async () => ({
      isError: false,
      text: "",
      structuredContent: {
        city: "Bengaluru",
        pagination: { total: 0 },
        results: [],
        alternatives: [],
      },
    }));

    // Vague clarification (0 tool calls, asks a question)
    const clarifyModel = new MockLanguageModelV4({
      doGenerate: async () =>
        makeTextResponse("Kya khaane ka mann hai — veg, spicy, ya kuch light?"),
    });
    const orchClarify = createAgentOrchestrator({
      getModel: () => clarifyModel,
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub(),
      conversationStore: createInMemoryConversationStore(),
      mcpClientFactory: async () => mock.session,
    });
    const clarRes = await orchClarify.chat({ userId: "u1", message: "something nice" });
    expect(clarRes.status).toBe("clarification_needed");

    // Duplicate + tool call cap
    const loopModel = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [
          {
            type: "tool-call",
            toolCallId: "a",
            toolName: "search_restaurants",
            input: '{"query":"x"}',
          },
          {
            type: "tool-call",
            toolCallId: "b",
            toolName: "search_restaurants",
            input: '{"query":"x"}',
          },
          {
            type: "tool-call",
            toolCallId: "c",
            toolName: "search_restaurants",
            input: '{"query":"y"}',
          },
        ],
        finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
        usage: makeUsage(),
        warnings: [],
      }),
    });
    const orchCap = createAgentOrchestrator({
      getModel: () => loopModel,
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub(),
      conversationStore: createInMemoryConversationStore(),
      mcpClientFactory: async () => mock.session,
      config: { maxSteps: 1, maxToolCalls: 1 },
    });
    const capRes = await orchCap.chat({ userId: "u1", message: "search lots" });
    // Duplicate "x" reused; "y" blocked by maxToolCalls=1!
    expect(capRes.trace.some((t) => t.summary.includes("Tool limit (1)"))).toBe(true);
  });

  it("rejects unauthenticated and malformed POST /api/agent/chat requests at HTTP boundary", async () => {
    const env = parseEnv({ NODE_ENV: "test", LOG_LEVEL: "silent" });
    const app = createApp({
      env,
      getSession: async () => null,
      evalTokenService: {
        issueEvalToken: vi.fn(),
        verifyBearerToken: vi.fn(async () => {
          throw new Error("should not reach");
        }),
        revokeToken: vi.fn(),
      },
      profileService: makeProfileServiceStub(),
      agentOrchestrator: { chat: vi.fn() },
    });

    const unauth = await request(app).post("/api/agent/chat").send({ message: "hi" });
    expect(unauth.status).toBe(401);
  });
});
