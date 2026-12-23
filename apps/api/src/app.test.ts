import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { parseEnv } from "./config/env.js";

function createTestApp() {
  const env = parseEnv({
    NODE_ENV: "test",
    PORT: "4000",
    WEB_ORIGIN: "http://localhost:3000",
    LOG_LEVEL: "silent",
  });
  return createApp({ env });
}

describe("twiggy-api foundation", () => {
  it("GET /health returns 200 with expected service identity", async () => {
    const app = createTestApp();
    const res = await request(app).get("/health");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.service).toBe("twiggy-api");
    expect(typeof res.body.timestamp).toBe("string");
    expect(Number.isNaN(Date.parse(res.body.timestamp))).toBe(false);
  });

  it("returns JSON 404 for unknown API routes", async () => {
    const app = createTestApp();
    const res = await request(app).get("/api/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/application\/json/i);
    expect(res.body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route not found: GET /api/does-not-exist",
      },
    });
  });

  it("returns JSON 400 when request body contains malformed JSON", async () => {
    const app = createTestApp();
    const res = await request(app)
      .post("/api/anything")
      .set("Content-Type", "application/json")
      .send("{invalid");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: {
        code: "INVALID_JSON",
        message: "Request body contains invalid JSON.",
      },
    });
  });

  it("omits x-powered-by header", async () => {
    const app = createTestApp();
    const res = await request(app).get("/health");

    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});
