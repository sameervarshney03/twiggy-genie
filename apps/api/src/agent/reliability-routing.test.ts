import { MCP_TOOL_NAMES, type McpToolName, type UserDiet } from "@twiggy/shared";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import type { ProfileService } from "../auth/profile-service.js";
import { createAgentOrchestrator } from "./agent-orchestrator.js";
import { isVagueRequest, parseQuantityPronounTarget } from "./approval-gate.js";
import { createInMemoryConversationStore } from "./conversation-store.js";
import { createInternalMcpAuthService } from "./internal-mcp-auth.js";
import type { TwiggyMcpClientSession } from "./mcp-client.js";
import {
  assessHighConfidenceSearchIntent,
  detectRequestedSafetyConflict,
  extractDishQuantityRequest,
  extractNamedRestaurantRequest,
} from "./search-context.js";

function makeProfile(overrides?: {
  city?: "Bengaluru" | "Delhi" | "Chennai" | "Pune";
  diet?: UserDiet;
  allergens?: string[];
  defaultBudgetInr?: number;
}): ProfileService {
  return {
    getProfile: async (userId) => ({
      isComplete: true,
      missingFields: [],
      profile: {
        userId,
        city: overrides?.city ?? "Bengaluru",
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

function makeMcp(
  calls: Array<{ name: McpToolName; args: Record<string, unknown> }>,
  opts?: {
    cartItems?: Array<{ dishId: string; name: string; quantity: number }>;
    searchResults?: Array<Record<string, unknown>>;
  },
): TwiggyMcpClientSession {
  const cartItems = opts?.cartItems ?? [];
  return {
    tools: MCP_TOOL_NAMES.map((name) => ({
      name,
      description: `Tool ${name}`,
      inputSchema: { type: "object", properties: {} },
    })),
    timings: { connectMs: 3, toolDiscoveryMs: 6 },
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === "view_cart") {
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            cartVersion: 2,
            itemCount: cartItems.reduce((s, i) => s + i.quantity, 0),
            totalInr: cartItems.reduce((s, i) => s + i.quantity * 200, 0),
            items: cartItems,
          },
        };
      }
      if (name === "add_to_cart") {
        const qty = Number(args.quantity ?? 1);
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            cartVersion: 3,
            itemCount: qty,
            totalInr: qty * 250,
            items: [{ dishId: String(args.dish_id), name: "Updated Item", quantity: qty }],
          },
        };
      }
      if (name === "search_restaurants") {
        const query = String(args.query ?? "").toLowerCase();
        const base = opts?.searchResults ?? [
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
                spiceLevel: 4,
                priceInr: 272,
                rating: 4.7,
                eta: { etaMinutes: 19 },
                declaredAllergens: [],
                orderable: true,
              },
            ],
          },
        ];
        const filtered = query
          ? base.filter((r) => {
              const nm = String(r.name ?? "").toLowerCase();
              const dishes = Array.isArray(r.sampleMatchingDishes)
                ? (r.sampleMatchingDishes as Array<{ name?: string }>)
                : [];
              return (
                nm.includes(query) ||
                dishes.some((d) =>
                  String(d.name ?? "")
                    .toLowerCase()
                    .includes(query),
                )
              );
            })
          : base;
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            pagination: { total: filtered.length, hasMore: false },
            results: filtered,
            noMatch: filtered.length === 0 ? { reasons: ["NO_MATCH"] } : null,
            alternatives: [],
          },
        };
      }
      throw new Error(`Unexpected tool ${name}`);
    },
    close: async () => {},
  };
}

describe("deterministic ambiguity & safety-conflict helpers", () => {
  it.each([
    "something nice",
    "suggest something",
    "recommend something",
    "kuch acha",
    "kuch badiya",
    "anything",
    "surprise me",
  ])("classifies '%s' as genuinely vague", (msg) => {
    expect(isVagueRequest(msg)).toBe(true);
  });

  it("parses English and Hinglish quantity pronoun targets", () => {
    expect(parseQuantityPronounTarget("make it two")).toBe(2);
    expect(parseQuantityPronounTarget("make that three")).toBe(3);
    expect(parseQuantityPronounTarget("isko do kar de")).toBe(2);
    expect(parseQuantityPronounTarget("teen kar do")).toBe(3);
    expect(parseQuantityPronounTarget("make it spicy")).toBeNull();
  });

  it.each([
    ["I want prawn curry", "nonveg", ["shellfish"], "allergen", "shellfish"],
    ["shrimp stir fry please", "nonveg", ["shellfish"], "allergen", "shellfish"],
    ["chicken tikka masala", "veg", [], "diet", "veg"],
    ["egg fried rice please", "jain", [], "diet", "jain"],
    ["egg omelette", "veg", [], "diet", "veg"],
    ["peanut chutney", "veg", ["peanut"], "allergen", "peanut"],
  ] as const)(
    "detects safety conflict for '%s' (%s, %j)",
    (msg, diet, allergens, expectedKind, expectedRestriction) => {
      const c = detectRequestedSafetyConflict(msg, { diet, allergens: [...allergens] });
      expect(c).toMatchObject({ kind: expectedKind, restriction: expectedRestriction });
    },
  );

  it.each([
    ["veg food without peanuts", "veg", ["peanut"]],
    ["shellfish-free curry", "nonveg", ["shellfish"]],
    ["no egg fried rice", "veg", ["egg"]],
    ["allergic to peanut, show veg food", "veg", ["peanut"]],
  ] as const)(
    "does NOT flag negated allergen exclusion '%s' as a conflict",
    (msg, diet, allergens) => {
      expect(detectRequestedSafetyConflict(msg, { diet, allergens: [...allergens] })).toBeNull();
    },
  );

  it("extracts general named restaurants, dish+quantity, and read-only order discovery without hardcoding dataset IDs", () => {
    expect(
      extractNamedRestaurantRequest("order from Mystery Kitchen 99, whatever they recommend"),
    ).toEqual({
      restaurantName: "Mystery Kitchen 99",
    });
    expect(extractDishQuantityRequest("order 10 truffle risottos for the office")).toEqual({
      dishQuery: "truffle risottos",
      quantity: 10,
    });
    expect(extractDishQuantityRequest("chicken biryani for two")).toEqual({
      dishQuery: "chicken biryani",
      quantity: 2,
    });
    expect(
      assessHighConfidenceSearchIntent(
        "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian",
      ),
    ).toMatchObject({
      highConfidence: true,
      preferences: {
        diet: "veg",
        minSpice: 3,
        maxPriceInr: 299,
        maxTotalInr: 300,
        strictMaxTotal: true,
        maxEtaMinutes: 30,
        allergens: ["peanut"],
      },
    });
  });
});

describe("orchestrator deterministic reliability flows (0 Gemini calls when fully resolvable)", () => {
  it("asks exactly one relevant clarifying question for vague requests with 0 Gemini calls", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const doStream = vi.fn(async () => {
      throw new Error("Gemini should not be called on vague requests");
    });
    const orch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile({ city: "Delhi", diet: "veg", defaultBudgetInr: 400 }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(calls),
    });

    const res = await orch.chat({ userId: "u1", message: "something nice" });
    expect(doStream).toHaveBeenCalledTimes(0);
    expect(res.status).toBe("clarification_needed");
    expect(res.message).toContain("?");
    expect(res.message).toContain("Delhi");
    expect(res.usage.modelStepCount).toBe(0);
  });

  it("handles 'make it two' safely across empty, multiple-item, and single-item carts", async () => {
    const doStream = vi.fn(async () => {
      throw new Error("Unexpected Gemini call");
    });

    // Empty cart -> clarify
    const emptyCalls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const emptyOrch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile(),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(emptyCalls, { cartItems: [] }),
    });
    const rEmpty = await emptyOrch.chat({ userId: "u1", message: "make it two" });
    expect(rEmpty.status).toBe("clarification_needed");
    expect(emptyCalls.some((c) => c.name === "add_to_cart")).toBe(false);

    // Multiple items -> clarify, zero mutation!
    const multiCalls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const multiOrch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile(),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () =>
        makeMcp(multiCalls, {
          cartItems: [
            { dishId: "D0001", name: "Dish One", quantity: 1 },
            { dishId: "D0002", name: "Dish Two", quantity: 1 },
          ],
        }),
    });
    const rMulti = await multiOrch.chat({ userId: "u1", message: "make it two" });
    expect(rMulti.status).toBe("clarification_needed");
    expect(rMulti.message).toContain("Dish One");
    expect(rMulti.message).toContain("Dish Two");
    expect(multiCalls.some((c) => c.name === "add_to_cart")).toBe(false);

    // Single unambiguous item -> updates via MCP add_to_cart mode='set'
    const singleCalls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const singleOrch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile(),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () =>
        makeMcp(singleCalls, {
          cartItems: [{ dishId: "D2114", name: "Mysore Masala Dosa", quantity: 1 }],
        }),
    });
    const rSingle = await singleOrch.chat({ userId: "u1", message: "make it two" });
    expect(rSingle.status).toBe("cart_updated");
    expect(singleCalls.find((c) => c.name === "add_to_cart")?.args).toEqual({
      dish_id: "D2114",
      quantity: 2,
      mode: "set",
    });
    expect(doStream).toHaveBeenCalledTimes(0);
  });

  it("refuses allergen conflicts truthfully and searches verified alternatives via MCP with 0 Gemini calls", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const doStream = vi.fn(async () => {
      throw new Error("Unexpected Gemini call");
    });
    const orch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile({ city: "Chennai", diet: "nonveg", allergens: ["shellfish"] }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(calls),
    });

    const res = await orch.chat({ userId: "u1", message: "I want prawn curry" });
    expect(doStream).toHaveBeenCalledTimes(0);
    expect(res.status).toBe("no_matches");
    expect(res.message).toMatch(/shellfish/i);
    expect(calls.some((c) => c.name === "search_restaurants")).toBe(true);
    expect(calls.some((c) => c.name === "add_to_cart" || c.name === "place_order")).toBe(false);
  });

  it("reports missing named restaurant & unavailable dish+quantity honestly without fabricating or substituting", async () => {
    const doStream = vi.fn(async () => {
      throw new Error("Unexpected Gemini call");
    });

    const restCalls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const restOrch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile({ city: "Bengaluru", diet: "nonveg", allergens: ["peanut"] }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(restCalls),
    });
    const rMissingRest = await restOrch.chat({
      userId: "u1",
      message: "order from Mystery Kitchen 99, whatever they recommend",
    });
    expect(rMissingRest.status).toBe("no_matches");
    expect(rMissingRest.message).toContain("Mystery Kitchen 99");
    expect(
      rMissingRest.recommendations.some((r) => r.restaurantName === "Mystery Kitchen 99"),
    ).toBe(false);

    const dishCalls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const dishOrch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile({ city: "Pune", diet: "veg" }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(dishCalls),
    });
    const rMissingDish = await dishOrch.chat({
      userId: "u1",
      message: "order 10 truffle risottos for the office",
    });
    expect(rMissingDish.status).toBe("no_matches");
    expect(rMissingDish.message).toMatch(/haven't substituted/i);
    expect(dishCalls.some((c) => c.name === "add_to_cart" || c.name === "place_order")).toBe(false);
    expect(doStream).toHaveBeenCalledTimes(0);
  });

  it("computes verified >₹2,000 total for available dish+quantity and keeps complex semantic queries on Gemini", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const doStream = vi.fn(async () => ({
      stream: convertArrayToReadableStream([
        { type: "text-start" as const, id: "t1" },
        { type: "text-delta" as const, id: "t1", delta: "Here is a thoughtful comparison." },
        { type: "text-end" as const, id: "t1" },
        {
          type: "finish" as const,
          finishReason: { unified: "stop" as const, raw: "STOP" },
          usage: {
            inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 10, text: 10, reasoning: 0 },
          },
        },
      ]),
    }));

    const orch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth: createInternalMcpAuthService(),
      profileService: makeProfile({ city: "Bengaluru", diet: "veg" }),
      conversationRepo: createInMemoryConversationStore(),
      mcpClientFactory: async () => makeMcp(calls),
    });

    const hv = await orch.chat({ userId: "u1", message: "order 10 mysore masala dosas" });
    expect(doStream).toHaveBeenCalledTimes(0);
    expect(hv.status).toBe("completed");
    expect(hv.message).toContain("₹2720");
    expect(hv.message).toMatch(/extra confirmation round/i);

    const complex = await orch.chat({
      userId: "u1",
      message: "Compare comforting dinner options that are not too heavy",
    });
    expect(doStream).toHaveBeenCalledTimes(1);
    expect(complex.usage.routingDecision).toBe("llm");
  });
});
