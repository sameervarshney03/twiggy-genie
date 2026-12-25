import http from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MCP_TOOL_NAMES } from "@twiggy/shared";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { EvalTokenService } from "../auth/eval-token-service.js";
import type { CartService } from "../commerce/cart-service.js";
import type { CatalogueService } from "../commerce/catalogue-service.js";
import type { CheckoutOrderService } from "../commerce/checkout-order-service.js";
import { parseEnv } from "../config/env.js";
import { HttpError } from "../middleware/error-handler.js";
import { formatToolError } from "./mcp-errors.js";
import {
  addToCartInputSchema,
  getMenuInputSchema,
  placeOrderToolInputSchema,
  searchRestaurantsInputSchema,
  viewCartInputSchema,
} from "./mcp-schemas.js";

function makeTestEnv() {
  return parseEnv({
    NODE_ENV: "test",
    PORT: "4000",
    WEB_ORIGIN: "http://localhost:3000",
    LOG_LEVEL: "silent",
  });
}

function makeStubServices() {
  const evalTokenService: EvalTokenService = {
    issueEvalToken: vi.fn(async () => "unused"),
    verifyBearerToken: vi.fn(async (raw: string) => {
      if (raw === "valid-token") {
        return { userId: "eval_user_1", authType: "eval_token", tokenId: "tok_1" };
      }
      if (raw === "expired-token") {
        throw new HttpError(401, "TOKEN_EXPIRED", "Evaluation token has expired.");
      }
      if (raw === "revoked-token") {
        throw new HttpError(401, "TOKEN_REVOKED", "Evaluation token has been revoked.");
      }
      throw new HttpError(401, "INVALID_TOKEN", "Invalid bearer token.");
    }),
    revokeToken: vi.fn(async () => true),
  };

  const catalogueService: CatalogueService = {
    searchRestaurants: vi.fn(async () => ({
      city: "Bengaluru" as const,
      appliedFilters: {
        effectiveDiet: "veg" as const,
        combinedAllergens: ["peanut"],
        query: null,
        cuisine: null,
        quantity: 1,
        sortBy: "relevance" as const,
      },
      results: [],
      pagination: { total: 0, limit: 20, offset: 0, hasMore: false },
      noMatch: {
        reasons: ["No matches"],
        suggestedClarifications: [],
      },
      alternatives: [],
    })),
    searchDishes: vi.fn(),
    getRestaurantById: vi.fn(),
    getRestaurantMenu: vi.fn(),
  };

  const cartService: CartService = {
    getCart: vi.fn(),
    addOrSetItem: vi.fn(),
    updateItem: vi.fn(),
    removeItem: vi.fn(),
    clearCart: vi.fn(),
  };

  const checkoutOrderService: CheckoutOrderService = {
    previewOrder: vi.fn(),
    placeOrder: vi.fn(),
    listOrders: vi.fn(),
    getOrderById: vi.fn(),
    trackOrder: vi.fn(),
    cancelOrder: vi.fn(),
  };

  return { evalTokenService, catalogueService, cartService, checkoutOrderService };
}

describe("MCP schemas and error sanitization", () => {
  it("rejects identity, pricing, and bypass fields on strict tool input schemas", () => {
    expect(
      placeOrderToolInputSchema.safeParse({
        confirmation_id: "550e8400-e29b-41d4-a716-446655440000",
        highValueConfirmed: true,
      }).success,
    ).toBe(false);

    expect(
      placeOrderToolInputSchema.safeParse({
        confirmation_id: "550e8400-e29b-41d4-a716-446655440000",
        force: true,
      }).success,
    ).toBe(false);

    expect(
      placeOrderToolInputSchema.safeParse({
        confirmation_id: "550e8400-e29b-41d4-a716-446655440000",
        userId: "someone-else",
      }).success,
    ).toBe(false);

    expect(
      addToCartInputSchema.safeParse({
        dish_id: "D0001",
        quantity: 1,
        priceInr: 1,
      }).success,
    ).toBe(false);

    expect(
      searchRestaurantsInputSchema.safeParse({
        userId: "victim",
      }).success,
    ).toBe(false);

    expect(
      getMenuInputSchema.safeParse({
        restaurant_id: "R001",
        ownerId: "victim",
      }).success,
    ).toBe(false);

    expect(viewCartInputSchema.safeParse({ userId: "victim" }).success).toBe(false);
    expect(viewCartInputSchema.safeParse({}).success).toBe(true);
    expect(searchRestaurantsInputSchema.safeParse({}).success).toBe(true);
    expect(addToCartInputSchema.safeParse({ dish_id: "D0001", quantity: 1 }).success).toBe(true);
    expect(
      placeOrderToolInputSchema.safeParse({
        confirmation_id: "550e8400-e29b-41d4-a716-446655440000",
      }).success,
    ).toBe(true);
  });

  it("sanitizes unexpected internal errors without leaking stack traces or DB details", () => {
    const res = formatToolError(new Error("postgresql://secret:pass@db.example/prod failed"));
    expect(res.isError).toBe(true);
    const text = (res.content[0] as { type: "text"; text: string }).text;
    expect(text).not.toContain("postgresql://");
    expect(text).not.toContain("secret");
    expect(JSON.parse(text)).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "The operation could not be completed due to an internal error.",
      },
    });
  });

  it("preserves stable machine-readable code for HttpError", () => {
    const res = formatToolError(new HttpError(409, "RESTAURANT_CLOSED", "Restaurant is closed."));
    expect(res.isError).toBe(true);
    const text = (res.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toEqual({
      error: {
        code: "RESTAURANT_CLOSED",
        message: "Restaurant is closed.",
      },
    });
  });
});

describe("MCP /mcp auth, origin, and stateless transport guards", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      ),
    );
  });

  it("rejects missing, malformed, invalid, expired, and revoked bearer tokens with 401 and no cookie fallback", async () => {
    const app = createApp({ env: makeTestEnv(), ...makeStubServices() });

    const missing = await request(app)
      .post("/mcp")
      .set("Cookie", "better-auth.session_token=should-never-be-used")
      .send({});
    expect(missing.status).toBe(401);
    expect(missing.headers["www-authenticate"]).toMatch(/^Bearer /);

    const malformed = await request(app).post("/mcp").set("Authorization", "Basic abc").send({});
    expect(malformed.status).toBe(401);
    expect(malformed.body.error.code).toBe("MALFORMED_AUTH_HEADER");

    const invalid = await request(app).post("/mcp").set("Authorization", "Bearer bad").send({});
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe("INVALID_TOKEN");

    const expired = await request(app)
      .post("/mcp")
      .set("Authorization", "Bearer expired-token")
      .send({});
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe("TOKEN_EXPIRED");

    const revoked = await request(app)
      .post("/mcp")
      .set("Authorization", "Bearer revoked-token")
      .send({});
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe("TOKEN_REVOKED");
  });

  it("rejects untrusted browser Origin with 403 and returns 405 on GET/DELETE", async () => {
    const app = createApp({ env: makeTestEnv(), ...makeStubServices() });

    const badOrigin = await request(app)
      .post("/mcp")
      .set("Origin", "https://evil.example")
      .set("Authorization", "Bearer valid-token")
      .send({});
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.body.error.code).toBe("FORBIDDEN_ORIGIN");

    const getRes = await request(app).get("/mcp").set("Authorization", "Bearer valid-token");
    expect(getRes.status).toBe(405);
    expect(getRes.headers.allow).toBe("POST");

    const delRes = await request(app).delete("/mcp").set("Authorization", "Bearer valid-token");
    expect(delRes.status).toBe(405);
    expect(delRes.headers.allow).toBe("POST");
  });

  it("advertises exactly the 8 mandated MCP tools with input/output schemas via real SDK Client", async () => {
    const stubs = makeStubServices();
    const app = createApp({ env: makeTestEnv(), ...stubs });
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    const client = new Client({ name: "unit-test-client", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: {
        headers: { Authorization: "Bearer valid-token" },
      },
    });

    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual([...MCP_TOOL_NAMES].sort());
      expect(tools).toHaveLength(8);

      for (const tool of tools) {
        expect(tool.description?.length ?? 0).toBeGreaterThan(20);
        expect(tool.inputSchema).toBeDefined();
        expect(tool.inputSchema.type).toBe("object");
        expect(tool.outputSchema).toBeDefined();
        expect(tool.outputSchema?.type).toBe("object");
        expect(tool.annotations).toBeDefined();
      }

      const preview = tools.find((t) => t.name === "preview_order")!;
      expect(preview.annotations?.readOnlyHint).toBe(false);

      const search = tools.find((t) => t.name === "search_restaurants")!;
      expect(search.annotations?.readOnlyHint).toBe(true);

      const placeOrder = tools.find((t) => t.name === "place_order")!;
      expect(placeOrder.inputSchema.required).toEqual(["confirmation_id"]);
      expect(placeOrder.inputSchema.additionalProperties).toBe(false);
    } finally {
      await client.close();
    }
  });
});
