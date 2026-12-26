import { MCP_TOOL_NAMES, type McpToolName, type UserDiet } from "@twiggy/shared";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import type { ProfileService } from "../auth/profile-service.js";
import { createAgentOrchestrator } from "./agent-orchestrator.js";
import { isExplicitApprovalMessage } from "./approval-gate.js";
import { createInMemoryConversationStore } from "./conversation-store.js";
import { createInternalMcpAuthService } from "./internal-mcp-auth.js";
import type { TwiggyMcpClientSession } from "./mcp-client.js";
import { assessHighConfidenceSearchIntent } from "./search-context.js";

function makeUsage() {
  return {
    inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 10, text: 10, reasoning: 0 },
  };
}

function makeProfile(overrides?: {
  userId?: string;
  city?: "Bengaluru" | "Delhi" | "Mumbai";
  diet?: UserDiet;
  allergens?: string[];
  defaultBudgetInr?: number;
}): ProfileService {
  return {
    getProfile: async (userId) => ({
      isComplete: true,
      missingFields: [],
      profile: {
        userId: overrides?.userId ?? userId,
        city: overrides?.city ?? "Bengaluru",
        address: null,
        lat: null,
        lng: null,
        diet: overrides?.diet ?? "nonveg",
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

function makeMcp(
  calls: Array<{ name: McpToolName; args: Record<string, unknown> }>,
  options?: { zeroMatches?: boolean },
): TwiggyMcpClientSession {
  return {
    tools: MCP_TOOL_NAMES.map((name) => ({
      name,
      description: `Tool ${name}`,
      inputSchema: { type: "object", properties: {} },
    })),
    timings: { connectMs: 4, toolDiscoveryMs: 8 },
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === "view_cart") {
        return {
          isError: false,
          text: "{}",
          structuredContent: { cartVersion: 1, itemCount: 0, totalInr: 0, items: [] },
        };
      }
      if (name === "search_restaurants") {
        if (options?.zeroMatches) {
          return {
            isError: false,
            text: "{}",
            structuredContent: {
              pagination: { total: 0, hasMore: false },
              results: [],
              noMatch: { reasons: ["NO_MATCH"] },
              alternatives: [],
            },
          };
        }
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            pagination: { total: 1, hasMore: false },
            results: [
              {
                id: "R085",
                name: "Sweet Corner 85",
                cuisine: "South Indian",
                rating: 4.7,
                isOpen: true,
                matchingDishCount: 1,
                sampleMatchingDishes: [
                  {
                    id: "D2114",
                    name: "Mysore Masala Dosa",
                    vegType: "veg",
                    jainFriendly: false,
                    spiceLevel: 4,
                    priceInr: 272,
                    prepMinutes: 12,
                    rating: 4.7,
                    eta: { etaMinutes: 19 },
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
      throw new Error(`Unexpected mutation/tool call: ${name}`);
    },
    close: async () => {},
  };
}

describe("high-confidence first-turn search assessment", () => {
  it("accepts complete unambiguous search requests (English + Hinglish + strict/inclusive bounds)", () => {
    expect(assessHighConfidenceSearchIntent("spicy veg under ₹300")).toMatchObject({
      highConfidence: true,
      preferences: {
        diet: "veg",
        minSpice: 3,
        maxPriceInr: 299,
        maxTotalInr: 300,
        strictMaxTotal: true,
      },
    });

    expect(
      assessHighConfidenceSearchIntent("vegetarian food within 30 minutes without peanuts"),
    ).toMatchObject({
      highConfidence: true,
      preferences: {
        diet: "veg",
        maxEtaMinutes: 30,
        allergens: ["peanut"],
      },
    });

    expect(assessHighConfidenceSearchIntent("healthy aur chatpata")).toMatchObject({
      highConfidence: true,
      preferences: {
        cuisine: "Healthy",
        minSpice: 3,
      },
    });

    expect(assessHighConfidenceSearchIntent("Jain food under 400")).toMatchObject({
      highConfidence: true,
      preferences: {
        diet: "jain",
        jainFriendly: true,
        maxPriceInr: 399,
        maxTotalInr: 400,
        strictMaxTotal: true,
      },
    });

    expect(assessHighConfidenceSearchIntent("show me Chinese food")).toMatchObject({
      highConfidence: true,
      preferences: { cuisine: "Chinese" },
    });

    expect(
      assessHighConfidenceSearchIntent("i want something spicy which is good for health"),
    ).toMatchObject({
      highConfidence: true,
      preferences: { cuisine: "Healthy", minSpice: 3 },
    });

    expect(assessHighConfidenceSearchIntent("veg at most ₹300")).toMatchObject({
      highConfidence: true,
      preferences: {
        diet: "veg",
        maxPriceInr: 300,
        maxTotalInr: 300,
        strictMaxTotal: false,
      },
    });

    expect(assessHighConfidenceSearchIntent("not spicy veg under 300")).toMatchObject({
      highConfidence: true,
      preferences: {
        diet: "veg",
        maxSpice: 2,
        maxPriceInr: 299,
        maxTotalInr: 300,
        strictMaxTotal: true,
      },
    });

    expect(assessHighConfidenceSearchIntent("no peanuts and without dairy veg")).toMatchObject({
      highConfidence: true,
      preferences: {
        diet: "veg",
        allergens: ["dairy", "peanut"],
      },
    });
  });

  it("rejects unresolved modifiers, negations, conflicts, dish names, actions, and profile conflicts", () => {
    const cases: Array<[string, string, UserDiet?]> = [
      ["Comforting spicy veg under ₹300", "unresolved_tokens"],
      ["Compare spicy veg under 300", "action_or_complex_verb"],
      ["spicy veg from Spice House 7", "action_or_complex_verb"],
      ["order 10 paneer biryanis for the office", "action_or_complex_verb"],
      ["add paneer butter masala to my cart", "action_or_complex_verb"],
      ["prawn curry", "unresolved_tokens"],
      ["not healthy", "unresolved_negation"],
      ["not vegetarian food", "unresolved_negation"],
      ["veg without onion", "unresolved_negation"],
      ["allergic to sesame", "unresolved_negation"],
      ["mild and very spicy veg", "conflicting_spice"],
      ["healthy chinese food", "multiple_cuisines"],
      ["veg chicken", "unresolved_tokens"],
      ["veg nonveg", "conflicting_diet"],
      ["jain nonveg", "conflicting_diet"],
      ["under 300 or under 500", "conflicting_budget"],
      ["within 20 min and under 30 min", "conflicting_eta"],
      ["under 0", "invalid_bound"],
      ["in 2 minutes", "invalid_bound"],
      ["something nice", "unresolved_tokens"],
      ["kuch accha", "unresolved_tokens"],
      ["hi", "unresolved_tokens"],
      ["spicy veg under 300?", "question_or_ambiguity"],
      ["spicy veg under 300", "diet_conflict_with_profile", "jain"],
    ];

    for (const [msg, expectedReason, profileDiet] of cases) {
      const res = assessHighConfidenceSearchIntent(msg, { profileDiet });
      expect(res.highConfidence, `expected '${msg}' to stay on Gemini`).toBe(false);
      expect(res.reason, `unexpected reason for '${msg}'`).toBe(expectedReason);
    }
  });
});

describe("agent routing, abort classification & safe timeout recovery", () => {
  it("routes all 6 canonical examples with zero Gemini calls and zero cart/order mutations", async () => {
    const examples = [
      "spicy veg under ₹300",
      "vegetarian food within 30 minutes without peanuts",
      "healthy aur chatpata",
      "Jain food under 400",
      "show me Chinese food",
      "i want something spicy which is good for health",
    ];

    for (const msg of examples) {
      const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
      const doStream = vi.fn(async () => {
        throw new Error("Gemini must not be called for high-confidence search!");
      });
      const internalMcpAuth = createInternalMcpAuthService();
      const orch = createAgentOrchestrator({
        getModel: () => new MockLanguageModelV4({ doStream }),
        modelId: "mock-gemini",
        mcpUrl: "http://127.0.0.1:4000/mcp",
        internalMcpAuth,
        profileService: makeProfile({ diet: "nonveg" }),
        conversationRepo: createInMemoryConversationStore(),
        mcpClientFactory: async () => makeMcp(calls),
      });

      const res = await orch.chat({ userId: "u1", message: msg });
      expect(doStream).toHaveBeenCalledTimes(0);
      expect(res.status).toBe("completed");
      expect(res.usage.modelStepCount).toBe(0);
      expect(res.usage.totalTokens).toBe(0);
      expect(res.usage.responseSource).toBe("deterministic_fast_path");
      expect(res.usage.routingDecision).toBe("high_confidence_search");
      expect(calls.filter((c) => c.name === "search_restaurants")).toHaveLength(1);
      expect(
        calls.some((c) =>
          ["add_to_cart", "preview_order", "place_order", "cancel_order"].includes(c.name),
        ),
      ).toBe(false);
      expect(internalMcpAuth.activeCount()).toBe(0);
    }
  });

  it("classifies AI SDK v7 `{ type: 'abort' }` timeout accurately and ignores late text deltas", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const internalMcpAuth = createInternalMcpAuthService();
    const orch = createAgentOrchestrator({
      getModel: () =>
        new MockLanguageModelV4({
          doStream: async () => {
            await new Promise((r) => setTimeout(r, 40));
            return {
              stream: convertArrayToReadableStream([
                { type: "text-start", id: "t1" },
                { type: "abort" },
                { type: "text-delta", id: "t1", delta: "late text should be ignored" },
                { type: "text-end", id: "t1" },
              ]),
            };
          },
        }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfile({ diet: "veg", allergens: ["peanut"] }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(calls),
      config: { timeoutMs: 25 },
    });

    const res = await orch.chat({
      userId: "u1",
      message: "tell me something comforting and cozy",
    });

    expect(res.status).toBe("provider_unavailable");
    expect(res.errorDiagnostic?.code).toBe("PROVIDER_TIMEOUT");
    expect(res.errorDiagnostic?.abortSource).toBe("timeout");
    expect(res.streamDiagnostics?.timedOut).toBe(true);
    expect(res.streamDiagnostics?.aborted).toBe(true);
    expect(res.message).not.toContain("late text should be ignored");
    expect(res.message).not.toMatch(/Done!/i);
    // Unresolved request must NOT invent a search call on timeout
    expect(calls.some((c) => c.name === "search_restaurants")).toBe(false);
    expect(internalMcpAuth.activeCount()).toBe(0);
  });

  it("handles client disconnect abort without persisting or running search recovery", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const controller = new AbortController();
    const convRepo = createInMemoryConversationStore();
    const internalMcpAuth = createInternalMcpAuthService();

    const orch = createAgentOrchestrator({
      getModel: () =>
        new MockLanguageModelV4({
          doStream: async () => {
            controller.abort();
            return {
              stream: convertArrayToReadableStream([{ type: "abort" }]),
            };
          },
        }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfile(),
      conversationRepo: convRepo,
      mcpClientFactory: async () => makeMcp(calls),
    });

    const res = await orch.chat({
      userId: "u1",
      message: "comforting spicy veg under 300",
      abortSignal: controller.signal,
    });

    expect(res.status).toBe("provider_unavailable");
    expect(res.errorDiagnostic?.abortSource).toBe("client_abort");
    expect(calls.some((c) => c.name === "search_restaurants")).toBe(false);
    expect(await convRepo.getMessages("u1", res.conversationId, 10, 0)).toMatchObject({
      messages: [],
    });
    expect(internalMcpAuth.activeCount()).toBe(0);
  });

  it("isolates active search preferences and allergens across conversations", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const convRepo = createInMemoryConversationStore();
    const internalMcpAuth = createInternalMcpAuthService();
    const doStream = vi.fn(async () => ({
      stream: convertArrayToReadableStream([
        {
          type: "finish" as const,
          finishReason: { unified: "stop" as const, raw: "STOP" },
          usage: makeUsage(),
        },
      ]),
    }));

    const orch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfile({ city: "Bengaluru", diet: "nonveg" }),
      conversationRepo: convRepo,
      mcpClientFactory: async () => makeMcp(calls),
    });

    // Conv 1: spicy veg under ₹300 without peanuts
    const c1 = await orch.chat({
      userId: "u1",
      message: "vegetarian food within 30 minutes without peanuts",
    });
    expect(calls.at(-1)?.args).toMatchObject({
      diet: "veg",
      maxEtaMinutes: 30,
      allergens: ["peanut"],
    });

    // Conv 2 (fresh): "show me food" must NOT leak Conv 1's preferences!
    const c2 = await orch.chat({ userId: "u1", message: "show me food" });
    expect(c2.conversationId).not.toBe(c1.conversationId);
    expect(calls.filter((c) => c.name === "search_restaurants")).toHaveLength(1);
    expect(c2.status).toBe("empty_response");
    expect(internalMcpAuth.activeCount()).toBe(0);
  });

  it("prevents duplicate search execution when timeout occurs after a search already ran", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    let step = 0;
    const orch = createAgentOrchestrator({
      getModel: () =>
        new MockLanguageModelV4({
          doStream: async () => {
            step += 1;
            if (step === 1) {
              return {
                stream: convertArrayToReadableStream([
                  {
                    type: "tool-call",
                    toolCallId: "tc-1",
                    toolName: "search_restaurants",
                    input: JSON.stringify({ diet: "veg", maxTotal: 300, strictMaxTotal: true }),
                  },
                  {
                    type: "finish",
                    finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
                    usage: makeUsage(),
                  },
                ]),
              };
            }
            const err = new Error("Timed out");
            err.name = "TimeoutError";
            throw err;
          },
        }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile(),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(calls),
    });

    const res = await orch.chat({
      userId: "u1",
      message: "Compare comforting veg under ₹300",
    });

    expect(res.status).toBe("recovered_with_results");
    expect(res.usage.routingDecision).toBe("timeout_recovery");
    expect(calls.filter((c) => c.name === "search_restaurants")).toHaveLength(1);
  });

  it("does NOT allow high-confidence routing to weaken a stricter permanent profile diet", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const doStream = vi.fn(async () => ({
      stream: convertArrayToReadableStream([
        { type: "text-start", id: "t1" },
        {
          type: "text-delta",
          id: "t1",
          delta: "Your profile is set to Jain, so I will only show Jain-friendly veg options.",
        },
        { type: "text-end", id: "t1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "STOP" },
          usage: makeUsage(),
        },
      ]),
    }));

    const orch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile({ diet: "jain" }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(calls),
    });

    const res = await orch.chat({ userId: "u1", message: "spicy veg under ₹300" });
    expect(doStream).toHaveBeenCalledTimes(1);
    expect(res.usage.routingDecision).toBe("llm");
    expect(res.message).toMatch(/Jain/i);
    expect(calls.some((c) => c.name === "search_restaurants")).toBe(false);
  });

  it("accepts punctuated explicit confirmations while still rejecting conditional edits", () => {
    expect(isExplicitApprovalMessage("yes, confirm")).toBe(true);
    expect(isExplicitApprovalMessage("ok, confirm")).toBe(true);
    expect(isExplicitApprovalMessage("haan, confirm kar de")).toBe(true);
    expect(isExplicitApprovalMessage("yes, confirm but change quantity")).toBe(false);
    expect(isExplicitApprovalMessage("yes, confirm without peanuts")).toBe(false);
  });
});
