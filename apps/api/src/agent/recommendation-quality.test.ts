import { MCP_TOOL_NAMES, type McpToolName } from "@twiggy/shared";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import type { ProfileService } from "../auth/profile-service.js";
import { buildGroundedSearchFallback, createAgentOrchestrator } from "./agent-orchestrator.js";
import { createInMemoryConversationStore } from "./conversation-store.js";
import { createInternalMcpAuthService } from "./internal-mcp-auth.js";
import type { TwiggyMcpClientSession } from "./mcp-client.js";
import {
  diversifyRecommendations,
  isShowMoreMessage,
  normalizeDishFamilyKey,
} from "./search-context.js";

function makeUsage() {
  return {
    inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 15, text: 15, reasoning: 0 },
  };
}

function makeDelhiProfileService(): ProfileService {
  return {
    getProfile: async () => ({
      isComplete: true,
      missingFields: [],
      profile: {
        userId: "u-delhi",
        city: "Delhi",
        address: null,
        lat: null,
        lng: null,
        diet: "nonveg",
        allergens: [],
        defaultBudgetInr: 500,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }),
    updateProfile: async () => {
      throw new Error("not used");
    },
  };
}

const R057_RESTAURANT = {
  id: "R057",
  name: "Tadka Co 57",
  city: "Delhi",
  cuisine: "Healthy",
  rating: 3.5,
  isOpen: true,
};

const R057_FOUR_DISHES = [
  {
    id: "D1416",
    name: "Sprouts Chaat (Special)",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 3,
    priceInr: 338,
    prepMinutes: 25,
    rating: 3.5,
    eta: { etaMinutes: 46 },
    declaredAllergens: [],
    orderable: true,
  },
  {
    id: "D1401",
    name: "Sprouts Chaat",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 3,
    priceInr: 405,
    prepMinutes: 25,
    rating: 3.3,
    eta: { etaMinutes: 46 },
    declaredAllergens: [],
    orderable: true,
  },
  {
    id: "D1415",
    name: "Sprouts Chaat (Special)",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 3,
    priceInr: 405,
    prepMinutes: 18,
    rating: 3.2,
    eta: { etaMinutes: 39 },
    declaredAllergens: [],
    orderable: true,
  },
  {
    id: "D1419",
    name: "Paneer Tikka Salad (Special)",
    vegType: "veg",
    jainFriendly: false,
    spiceLevel: 3,
    priceInr: 270,
    prepMinutes: 12,
    rating: 3.1,
    eta: { etaMinutes: 33 },
    declaredAllergens: ["dairy"],
    orderable: true,
  },
];

function makeR057McpSession(calls: Array<{ name: McpToolName; args: Record<string, unknown> }>) {
  const session: TwiggyMcpClientSession = {
    tools: MCP_TOOL_NAMES.map((name) => ({
      name,
      description: `Tool ${name}`,
      inputSchema: { type: "object", properties: {} },
    })),
    timings: { connectMs: 5, toolDiscoveryMs: 10 },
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
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            city: "Delhi",
            pagination: { total: 1, hasMore: false },
            results: [
              {
                ...R057_RESTAURANT,
                matchingDishCount: 4,
                // Simulate real backend slicing top 3 by rating (D1419 omitted here!)
                sampleMatchingDishes: R057_FOUR_DISHES.slice(0, 3),
              },
            ],
            noMatch: null,
            alternatives: [],
          },
        };
      }
      if (name === "get_menu") {
        return {
          isError: false,
          text: "{}",
          structuredContent: {
            restaurant: R057_RESTAURANT,
            items: R057_FOUR_DISHES,
          },
        };
      }
      throw new Error(`Unexpected tool ${name}`);
    },
    close: async () => {},
  };
  return session;
}

describe("recommendation quality, diversity & honest superlatives", () => {
  it("normalizes dish families and puts diverse dishes ahead of duplicate variants", () => {
    expect(normalizeDishFamilyKey("Sprouts Chaat (Special)")).toBe("sprouts chaat");
    expect(normalizeDishFamilyKey("Sprouts Chaat")).toBe("sprouts chaat");
    expect(normalizeDishFamilyKey("Paneer Tikka Salad (Special)")).toBe("paneer tikka salad");
    expect(isShowMoreMessage("show more")).toBe(true);
    expect(isShowMoreMessage("aur dikhao")).toBe(true);
    expect(isShowMoreMessage("show me food")).toBe(false);

    const diversified = diversifyRecommendations(
      R057_FOUR_DISHES.map((d) => ({
        restaurantId: "R057",
        restaurantName: "Tadka Co 57",
        dishId: d.id,
        dishName: d.name,
      })),
      5,
    );
    // D1416 (Sprouts Chaat) and D1419 (Paneer Tikka Salad) MUST come first!
    expect(diversified.map((x) => x.dishId)).toEqual(["D1416", "D1419", "D1401", "D1415"]);
  });

  it("avoids awkward superlatives for 1 option and qualifies claims for multiple options", () => {
    const single = buildGroundedSearchFallback([
      {
        restaurantId: "R057",
        restaurantName: "Tadka Co 57",
        dishId: "D1416",
        dishName: "Sprouts Chaat (Special)",
        priceInr: 338,
        etaMinutes: 46,
      },
    ]);
    expect(single).toBe(
      "I found Sprouts Chaat (Special) at Tadka Co 57 for ₹338, with an estimated delivery time of 46 minutes.",
    );
    expect(single).not.toMatch(/fastest|cheapest|best/i);

    const multiSameRest = buildGroundedSearchFallback([
      {
        restaurantId: "R057",
        restaurantName: "Tadka Co 57",
        dishId: "D1416",
        dishName: "Sprouts Chaat (Special)",
        priceInr: 338,
        etaMinutes: 46,
      },
      {
        restaurantId: "R057",
        restaurantName: "Tadka Co 57",
        dishId: "D1419",
        dishName: "Paneer Tikka Salad (Special)",
        priceInr: 270,
        etaMinutes: 33,
      },
    ]);
    expect(multiSameRest).toContain("I found 2 matching dishes from Tadka Co 57.");
    expect(multiSameRest).toContain(
      "Among these options, the fastest is Paneer Tikka Salad (Special) at ₹270 (~33 min).",
    );

    const tiedEta = buildGroundedSearchFallback([
      {
        restaurantId: "R057",
        restaurantName: "Tadka Co 57",
        dishId: "D1416",
        dishName: "Sprouts Chaat (Special)",
        priceInr: 338,
        etaMinutes: 46,
      },
      {
        restaurantId: "R057",
        restaurantName: "Tadka Co 57",
        dishId: "D1401",
        dishName: "Sprouts Chaat",
        priceInr: 405,
        etaMinutes: 46,
      },
    ]);
    expect(tiedEta).not.toMatch(/fastest/i);
    expect(tiedEta).toContain(
      "Among these options, the lowest-priced is Sprouts Chaat (Special) at ₹338.",
    );
  });

  it("enriches single-restaurant search via get_menu MCP tool and runs 'show me food' / 'show more' with ZERO Gemini calls", async () => {
    const calls: Array<{ name: McpToolName; args: Record<string, unknown> }> = [];
    const internalMcpAuth = createInternalMcpAuthService();
    const convRepo = createInMemoryConversationStore();
    const doStream = vi.fn(async () => ({
      stream: convertArrayToReadableStream([
        {
          type: "tool-call" as const,
          toolCallId: "s1",
          toolName: "search_restaurants",
          input: JSON.stringify({ cuisine: "Healthy", minSpice: 3 }),
        },
        {
          type: "finish" as const,
          finishReason: { unified: "tool-calls" as const, raw: "TOOL_CALLS" },
          usage: makeUsage(),
        },
      ]),
    }));

    const orch = createAgentOrchestrator({
      getModel: () => new MockLanguageModelV4({ doStream }),
      modelId: "mock-gemini",
      mcpUrl: "http://127.0.0.1:4000/mcp",
      internalMcpAuth,
      profileService: makeDelhiProfileService(),
      conversationRepo: convRepo,
      mcpClientFactory: async () => makeR057McpSession(calls),
    });

    // Turn 1: High-confidence search -> 0 Gemini calls, search_restaurants + automatic get_menu enrichment -> all 4 diverse dishes!
    const t1 = await orch.chat({
      userId: "u-delhi",
      message: "i want something spicy which is good for health",
    });
    expect(doStream).toHaveBeenCalledTimes(0);
    expect(calls.some((c) => c.name === "search_restaurants")).toBe(true);
    expect(calls.some((c) => c.name === "get_menu" && c.args.restaurant_id === "R057")).toBe(true);
    expect(t1.usage.modelStepCount).toBe(0);
    expect(t1.usage.responseSource).toBe("deterministic_fast_path");
    expect(t1.usage.routingDecision).toBe("high_confidence_search");
    expect(t1.recommendations.map((r) => r.dishId)).toEqual(["D1416", "D1419", "D1401", "D1415"]);
    expect(t1.message).toContain("I found 4 matching dishes from Tadka Co 57.");
    expect(t1.message).toContain(
      "Among these options, the fastest is Paneer Tikka Salad (Special)",
    );
    expect(t1.timings?.timeToFirstRecommendationMs).toBeGreaterThanOrEqual(0);

    // Turn 2: "show me food" -> ZERO additional Gemini calls (continuation fast path)!
    const t2 = await orch.chat({
      userId: "u-delhi",
      conversationId: t1.conversationId,
      message: "show me food",
    });
    expect(doStream).toHaveBeenCalledTimes(0);
    expect(t2.usage.modelStepCount).toBe(0);
    expect(t2.usage.responseSource).toBe("deterministic_fast_path");
    expect(t2.usage.routingDecision).toBe("continuation_fast_path");
    expect(t2.recommendations.map((r) => r.dishId)).toEqual(["D1416", "D1419", "D1401", "D1415"]);

    // Turn 3: "show more" -> already saw all 4 eligible dishes, honestly reports exhaustion with 0 Gemini calls!
    const t3 = await orch.chat({
      userId: "u-delhi",
      conversationId: t1.conversationId,
      message: "show more",
    });
    expect(doStream).toHaveBeenCalledTimes(0);
    expect(t3.usage.modelStepCount).toBe(0);
    expect(t3.usage.responseSource).toBe("deterministic_fast_path");
    expect(t3.usage.routingDecision).toBe("continuation_fast_path");
    expect(t3.status).toBe("no_matches");
    expect(t3.message).toMatch(/already shown all matching options/i);
    expect(internalMcpAuth.activeCount()).toBe(0);
  });
});
