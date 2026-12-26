import { MCP_TOOL_NAMES, type McpToolName } from "@twiggy/shared";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { ProfileService } from "../auth/profile-service.js";
import { createAgentOrchestrator } from "./agent-orchestrator.js";
import { createInMemoryConversationStore } from "./conversation-store.js";
import { createInternalMcpAuthService } from "./internal-mcp-auth.js";
import type { TwiggyMcpClientSession } from "./mcp-client.js";
import {
  extractSearchPreferencesFromMessage,
  isExplicitTopicReset,
  isGenericContinuationMessage,
  mergeSearchPreferences,
} from "./search-context.js";

function makeUsage() {
  return {
    inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 5, text: 5, reasoning: 0 },
  };
}

function makeEmptyStream(finishReason: "stop" | "length" | "other" = "stop") {
  return {
    stream: convertArrayToReadableStream([
      {
        type: "finish",
        finishReason: { unified: finishReason, raw: finishReason.toUpperCase() },
        usage: makeUsage(),
      },
    ]),
  };
}

function makeProfileServiceStub(overrides?: {
  city?: "Bengaluru" | "Delhi";
  diet?: "veg" | "nonveg";
  allergens?: string[];
  defaultBudgetInr?: number;
}): ProfileService {
  return {
    getProfile: async () => ({
      isComplete: true,
      missingFields: [],
      profile: {
        userId: "u-test",
        city: overrides?.city ?? "Delhi",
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

function makeMcpSession(
  handler: (
    name: McpToolName,
    args: Record<string, unknown>,
  ) => Promise<{
    isError: boolean;
    errorCode?: string;
    text: string;
    structuredContent: Record<string, unknown> | null;
  }>,
): TwiggyMcpClientSession {
  return {
    tools: MCP_TOOL_NAMES.map((name) => ({
      name,
      description: `Tool ${name}`,
      inputSchema: { type: "object", properties: {} },
    })),
    timings: { connectMs: 10, toolDiscoveryMs: 20 },
    callTool: handler,
    close: async () => {},
  };
}

describe("search-context semantic intent & preference retention", () => {
  it("extracts Healthy + spice preferences from English and Hinglish descriptive prompts", () => {
    expect(
      extractSearchPreferencesFromMessage("i want something spicy which is good for health"),
    ).toEqual({ cuisine: "Healthy", minSpice: 3 });

    expect(extractSearchPreferencesFromMessage("Kuch healthy aur chatpata chahiye")).toEqual({
      cuisine: "Healthy",
      minSpice: 3,
    });

    expect(extractSearchPreferencesFromMessage("Gym ke baad kuch acha khana hai")).toEqual({
      cuisine: "Healthy",
    });

    expect(extractSearchPreferencesFromMessage("Something light under ₹300 in 25 min")).toEqual({
      cuisine: "Healthy",
      maxPriceInr: 299,
      maxTotalInr: 300,
      strictMaxTotal: true,
      maxEtaMinutes: 25,
    });
  });

  it("recognizes generic continuations and explicit topic resets", () => {
    expect(isGenericContinuationMessage("show me food")).toBe(true);
    expect(isGenericContinuationMessage("okay show me")).toBe(true);
    expect(isGenericContinuationMessage("haan dikhao")).toBe(true);
    expect(isGenericContinuationMessage("aur dikhao")).toBe(true);
    expect(isGenericContinuationMessage("show options")).toBe(true);
    expect(isGenericContinuationMessage("Actually I want biryani instead")).toBe(false);
    expect(isExplicitTopicReset("Forget that, show me something completely different")).toBe(true);
  });

  it("updates changed preferences deliberately while keeping hard allergens on topic reset", () => {
    const base = {
      cuisine: "Healthy" as const,
      minSpice: 3,
      maxTotalInr: 300,
      strictMaxTotal: true,
      allergens: ["peanut"],
    };

    const switchedMild = mergeSearchPreferences(base, { maxSpice: 2 });
    expect(switchedMild.maxSpice).toBe(2);
    expect(switchedMild.minSpice).toBeUndefined();
    expect(switchedMild.maxTotalInr).toBe(300);
    expect(switchedMild.strictMaxTotal).toBe(true);
    expect(switchedMild.allergens).toEqual(["peanut"]);

    const resetTopic = mergeSearchPreferences(base, { cuisine: "Biryani" }, { topicReset: true });
    expect(resetTopic.cuisine).toBe("Biryani");
    expect(resetTopic.minSpice).toBeUndefined();
    expect(resetTopic.allergens).toEqual(["peanut"]);
  });
});

describe("outcome-aware empty model output handling (no generic Done! fallback)", () => {
  it("never returns 'Done!' or completed status when model emits empty text with no tools and no preferences", async () => {
    const internalMcpAuth = createInternalMcpAuthService();
    const orch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream: async () => makeEmptyStream("stop") }),
      modelId: "mock-empty",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub(),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () =>
        makeMcpSession(async () => ({
          isError: false,
          text: "{}",
          structuredContent: { cartVersion: 1, itemCount: 0, totalInr: 0, items: [] },
        })),
    });

    const res = await orch.chat({ userId: "u1", message: "hello there" });
    expect(res.status).toBe("empty_response");
    expect(res.status).not.toBe("completed");
    expect(res.message).not.toMatch(/Done!/i);
    expect(res.usage.responseSource).toBe("empty_model_recovery");
    expect(res.streamDiagnostics?.textDeltaCount).toBe(0);
    expect(res.streamDiagnostics?.finishReason).toBe("stop");
    expect(internalMcpAuth.activeCount()).toBe(0);
  });

  it("retains Healthy + spice preference across empty turn and searches accurately on 'show me food'", async () => {
    const internalMcpAuth = createInternalMcpAuthService();
    const convRepo = createInMemoryConversationStore();
    const searchArgsSeen: Array<Record<string, unknown>> = [];

    const orch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream: async () => makeEmptyStream("stop") }),
      modelId: "mock-empty",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub({ city: "Delhi", diet: "nonveg" }),
      conversationRepo: convRepo,
      mcpClientFactory: async () =>
        makeMcpSession(async (name, args) => {
          if (name === "view_cart") {
            return {
              isError: false,
              text: "{}",
              structuredContent: { cartVersion: 1, itemCount: 0, totalInr: 0, items: [] },
            };
          }
          searchArgsSeen.push(args);
          return {
            isError: false,
            text: "{}",
            structuredContent: {
              pagination: { total: 1 },
              results: [
                {
                  id: "R057",
                  name: "Tadka Co 57",
                  cuisine: "Healthy",
                  rating: 4.5,
                  isOpen: true,
                  sampleMatchingDishes: [
                    {
                      id: "D1419",
                      name: "Paneer Tikka Salad (Special)",
                      vegType: "veg",
                      spiceLevel: 3,
                      priceInr: 270,
                      rating: 4.5,
                      eta: { etaMinutes: 25 },
                      declaredAllergens: ["dairy"],
                    },
                  ],
                },
              ],
              noMatch: null,
              alternatives: [],
            },
          };
        }),
    });

    const turn1 = await orch.chat({
      userId: "u1",
      message: "i want something comforting and spicy which is good for health",
    });
    expect(turn1.status).toBe("clarification_needed");
    expect(turn1.message).not.toMatch(/Done!/i);
    expect(turn1.message).toMatch(/Healthy cuisine/i);
    expect(turn1.message).toMatch(/spice 3\+/i);
    // Must not fabricate calorie/macro/protein claims
    expect(turn1.message).not.toMatch(/calorie|protein|macro|kcal/i);

    const turn2 = await orch.chat({
      userId: "u1",
      conversationId: turn1.conversationId,
      message: "show me food",
    });
    expect(searchArgsSeen).toHaveLength(1);
    expect(searchArgsSeen[0]).toMatchObject({ cuisine: "Healthy", minSpice: 3 });
    expect(turn2.recommendations).toHaveLength(1);
    expect(turn2.recommendations[0]?.dishId).toBe("D1419");
    expect(turn2.message).toContain("Paneer Tikka Salad (Special)");

    // Fresh new conversation MUST NOT inherit stale preferences!
    const freshConv = await orch.chat({
      userId: "u1",
      message: "show me food",
    });
    expect(searchArgsSeen).toHaveLength(1);
    expect(freshConv.status).toBe("empty_response");
  });

  it("handles zero-match search with empty model text as truthful no_matches", async () => {
    const internalMcpAuth = createInternalMcpAuthService();
    let step = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        step += 1;
        if (step === 1) {
          return {
            stream: convertArrayToReadableStream([
              {
                type: "tool-call",
                toolCallId: "tc-zero",
                toolName: "search_restaurants",
                input: JSON.stringify({ query: "unicorn pizza", maxTotal: 200 }),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
                usage: makeUsage(),
              },
            ]),
          };
        }
        return makeEmptyStream("stop");
      },
    });

    const orch = createAgentOrchestrator({
      getModel: () => model,
      modelId: "mock-zero",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub({ city: "Delhi" }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () =>
        makeMcpSession(async (name) => {
          if (name === "view_cart") {
            return {
              isError: false,
              text: "{}",
              structuredContent: { cartVersion: 1, itemCount: 0, totalInr: 0, items: [] },
            };
          }
          return {
            isError: false,
            text: "{}",
            structuredContent: {
              pagination: { total: 0 },
              results: [],
              noMatch: { reasons: ["NO_MATCH"] },
              alternatives: [{ id: "D1" }],
            },
          };
        }),
    });

    const res = await orch.chat({ userId: "u1", message: "unicorn pizza under 200" });
    expect(res.status).toBe("no_matches");
    expect(res.message).toMatch(/couldn't find exact matches/i);
    expect(res.message).toMatch(/1 safer nearby alternative/i);
    expect(res.message).not.toMatch(/Done!/i);
  });

  it("handles empty model output after cart mutation as truthful cart_updated", async () => {
    const internalMcpAuth = createInternalMcpAuthService();
    let step = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        step += 1;
        if (step === 1) {
          return {
            stream: convertArrayToReadableStream([
              {
                type: "tool-call",
                toolCallId: "tc-add",
                toolName: "add_to_cart",
                input: JSON.stringify({ dish_id: "D1419", quantity: 1 }),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "TOOL_CALLS" },
                usage: makeUsage(),
              },
            ]),
          };
        }
        return makeEmptyStream("stop");
      },
    });

    const orch = createAgentOrchestrator({
      getModel: () => model,
      modelId: "mock-cart",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeProfileServiceStub({ city: "Delhi" }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () =>
        makeMcpSession(async (name) => {
          if (name === "view_cart") {
            return {
              isError: false,
              text: "{}",
              structuredContent: { cartVersion: 1, itemCount: 0, totalInr: 0, items: [] },
            };
          }
          return {
            isError: false,
            text: "{}",
            structuredContent: {
              cartVersion: 2,
              itemCount: 1,
              totalInr: 270,
              items: [{ dishId: "D1419", name: "Paneer Tikka Salad (Special)", quantity: 1 }],
            },
          };
        }),
    });

    const res = await orch.chat({ userId: "u1", message: "add D1419 to my cart" });
    expect(res.status).toBe("cart_updated");
    expect(res.message).toContain("1 item");
    expect(res.message).toContain("₹270");
    expect(res.message).not.toMatch(/Done!/i);
  });
});
