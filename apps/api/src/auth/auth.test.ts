import crypto from "node:crypto";
import { USER_DIETS } from "@twiggy/shared";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { parseEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import {
  createEvalTokenService,
  type EvalTokenRepository,
  type EvalUserProvisionRecord,
} from "./eval-token-service.js";
import {
  createProfileService,
  type ProfileRepository,
  type StoredUserProfileRow,
  type UpsertProfileValues,
} from "./profile-service.js";
import { hashBearerToken } from "./token-crypto.js";
import { assertOwnedByUser, isReservedEvalEmail } from "./types.js";

function createInMemoryHarness(opts?: {
  ttlSeconds?: number;
  rateLimitPerMin?: number;
  now?: () => Date;
  failProvision?: boolean;
}) {
  const users = new Map<string, { id: string; email: string }>();
  const profiles = new Map<string, StoredUserProfileRow>();
  const tokensByHash = new Map<
    string,
    { id: string; userId: string; tokenHash: string; expiresAt: Date; revokedAt: Date | null }
  >();
  const sessionCookies = new Map<string, string>(); // cookieToken -> userId

  const evalRepo: EvalTokenRepository = {
    async createEvalUserWithToken(record: EvalUserProvisionRecord): Promise<void> {
      // Simulate transactional rollback when a write fails
      if (opts?.failProvision) {
        throw new Error("Simulated transactional write failure");
      }
      users.set(record.userId, { id: record.userId, email: record.email });
      const nowDate = new Date();
      profiles.set(record.userId, {
        userId: record.userId,
        city: record.city,
        address: null,
        lat: null,
        lng: null,
        diet: record.diet,
        allergens: [...record.allergens],
        defaultBudgetInr: record.defaultBudgetInr,
        createdAt: nowDate,
        updatedAt: nowDate,
      });
      tokensByHash.set(record.tokenHash, {
        id: crypto.randomUUID(),
        userId: record.userId,
        tokenHash: record.tokenHash,
        expiresAt: record.expiresAt,
        revokedAt: null,
      });
    },
    async findByTokenHash(tokenHash: string) {
      const token = tokensByHash.get(tokenHash);
      if (!token) return null;
      return {
        id: token.id,
        userId: token.userId,
        expiresAt: token.expiresAt,
        revokedAt: token.revokedAt,
        userExists: users.has(token.userId),
      };
    },
    async revokeByIdForUser(tokenId: string, userId: string, revokedAt: Date) {
      for (const token of tokensByHash.values()) {
        if (token.id === tokenId && token.userId === userId) {
          token.revokedAt = revokedAt;
          return true;
        }
      }
      return false;
    },
  };

  const profileRepo: ProfileRepository = {
    async findByUserId(userId: string) {
      return profiles.get(userId) ?? null;
    },
    async upsertForUser(values: UpsertProfileValues) {
      const existing = profiles.get(values.userId);
      const nowDate = new Date();
      const row: StoredUserProfileRow = {
        userId: values.userId,
        city: values.city,
        address: values.address,
        lat: values.lat,
        lng: values.lng,
        diet: values.diet,
        allergens: [...values.allergens],
        defaultBudgetInr: values.defaultBudgetInr,
        createdAt: existing?.createdAt ?? nowDate,
        updatedAt: nowDate,
      };
      profiles.set(values.userId, row);
      return row;
    },
  };

  const evalTokenService = createEvalTokenService({
    repo: evalRepo,
    ttlSeconds: opts?.ttlSeconds ?? 3600,
    now: opts?.now,
  });
  const profileService = createProfileService({ repo: profileRepo });

  const env = parseEnv({
    NODE_ENV: "test",
    PORT: "4000",
    WEB_ORIGIN: "http://localhost:3000",
    LOG_LEVEL: "silent",
    EVAL_TOKEN_RATE_LIMIT_PER_MIN: String(opts?.rateLimitPerMin ?? 120),
  });

  const app = createApp({
    env,
    authHandler: (_req, res) => {
      res.status(200).json({ ok: true });
    },
    getSession: async (req) => {
      const cookie = req.headers.cookie ?? "";
      const match = /better-auth\.session_token=([^;\s]+)/.exec(cookie);
      if (!match || !match[1]) return null;
      const userId = sessionCookies.get(match[1]);
      return userId ? { userId } : null;
    },
    evalTokenService,
    profileService,
  });

  return { app, users, profiles, tokensByHash, sessionCookies, evalTokenService };
}

describe("POST /api/eval/token and bearer auth", () => {
  it("accepts exact contract payload and returns ONLY token", async () => {
    const { app, tokensByHash } = createInMemoryHarness();
    const res = await request(app)
      .post("/api/eval/token")
      .send({ diet: "veg", allergens: ["Peanuts"], city: "Bengaluru", budget: 500 });

    expect(res.status).toBe(201);
    expect(Object.keys(res.body)).toEqual(["token"]);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.token.length).toBeGreaterThanOrEqual(40);
    expect(res.headers["cache-control"]).toBe("no-store");

    // Raw token MUST NOT be stored; only SHA-256 hash exists
    const rawToken = res.body.token as string;
    expect(tokensByHash.has(rawToken)).toBe(false);
    expect(tokensByHash.has(hashBearerToken(rawToken))).toBe(true);
  });

  it("supports all four diet values including eggetarian", async () => {
    const { app } = createInMemoryHarness();
    for (const diet of USER_DIETS) {
      const res = await request(app)
        .post("/api/eval/token")
        .send({ diet, allergens: [], city: "Mumbai", budget: 600 });
      expect(res.status).toBe(201);
      expect(typeof res.body.token).toBe("string");
    }
  });

  it("creates distinct isolated users for two identical profile payloads", async () => {
    const { app } = createInMemoryHarness();
    const payload = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };

    const first = await request(app).post("/api/eval/token").send(payload);
    const second = await request(app).post("/api/eval/token").send(payload);

    expect(first.body.token).not.toBe(second.body.token);

    const p1 = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${first.body.token as string}`);
    const p2 = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${second.body.token as string}`);

    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(p1.body.profile.userId).not.toBe(p2.body.profile.userId);
    expect(p1.body.profile.allergens).toEqual(["peanut"]);
    expect(p1.body.profile.lat).toBeNull();
    expect(p1.body.profile.lng).toBeNull();
    expect(p1.body.profile.tokenHash).toBeUndefined();
    expect(p1.body.profile.password).toBeUndefined();
  });

  it("leaves no orphan user records on invalid input or transactional failure", async () => {
    const clean = createInMemoryHarness();
    const badRes = await request(clean.app)
      .post("/api/eval/token")
      .send({ diet: "vegan", allergens: [], city: "Bengaluru", budget: 500 });
    expect(badRes.status).toBe(400);
    expect(clean.users.size).toBe(0);
    expect(clean.profiles.size).toBe(0);
    expect(clean.tokensByHash.size).toBe(0);

    const failing = createInMemoryHarness({ failProvision: true });
    const failRes = await request(failing.app)
      .post("/api/eval/token")
      .send({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    expect(failRes.status).toBe(500);
    expect(failing.users.size).toBe(0);
    expect(failing.profiles.size).toBe(0);
    expect(failing.tokensByHash.size).toBe(0);
  });

  it("rejects missing, malformed, invalid, expired, and revoked tokens", async () => {
    let fakeNow = new Date("2026-12-24T12:00:00Z");
    const { app, evalTokenService, tokensByHash } = createInMemoryHarness({
      ttlSeconds: 60,
      now: () => fakeNow,
    });

    // Missing credentials
    const missing = await request(app).get("/api/profile");
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe("UNAUTHENTICATED");

    // Malformed Authorization header
    const malformed = await request(app).get("/api/profile").set("Authorization", "Basic abc123");
    expect(malformed.status).toBe(401);
    expect(malformed.body.error.code).toBe("MALFORMED_AUTH_HEADER");

    // Unknown token
    const invalid = await request(app)
      .get("/api/profile")
      .set("Authorization", "Bearer nonexistent-token");
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe("INVALID_TOKEN");

    // Valid token -> expired
    const issued = await request(app)
      .post("/api/eval/token")
      .send({ diet: "jain", allergens: [], city: "Delhi", budget: 400 });
    const rawToken = issued.body.token as string;
    const stored = tokensByHash.get(hashBearerToken(rawToken))!;

    fakeNow = new Date("2026-12-24T12:02:00Z");
    const expired = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${rawToken}`);
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe("TOKEN_EXPIRED");

    // Revoked token (takes precedence even if expired)
    await evalTokenService.revokeToken(stored.id, stored.userId);
    const revoked = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${rawToken}`);
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe("TOKEN_REVOKED");
  });

  it("never falls back to valid cookie when bearer header is invalid and rejects conflicting identities", async () => {
    const { app, sessionCookies } = createInMemoryHarness();
    sessionCookies.set("sess-a", "user-session-a");

    // Invalid bearer + valid cookie MUST return 401 (no silent fallback)
    const noFallback = await request(app)
      .get("/api/profile")
      .set("Authorization", "Bearer invalid-token")
      .set("Cookie", "better-auth.session_token=sess-a");
    expect(noFallback.status).toBe(401);
    expect(noFallback.body.error.code).toBe("INVALID_TOKEN");

    // Valid bearer for user B + valid cookie for user A -> CONFLICTING_CREDENTIALS
    const evalRes = await request(app)
      .post("/api/eval/token")
      .send({ diet: "veg", allergens: [], city: "Pune", budget: 300 });
    const conflicting = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${evalRes.body.token as string}`)
      .set("Cookie", "better-auth.session_token=sess-a");
    expect(conflicting.status).toBe(401);
    expect(conflicting.body.error.code).toBe("CONFLICTING_CREDENTIALS");
  });

  it("enforces generous rate limiting on POST /api/eval/token", async () => {
    const { app } = createInMemoryHarness({ rateLimitPerMin: 10 });
    for (let i = 0; i < 10; i++) {
      const ok = await request(app)
        .post("/api/eval/token")
        .send({ diet: "veg", allergens: [], city: "Chennai", budget: 500 });
      expect(ok.status).toBe(201);
    }
    const blocked = await request(app)
      .post("/api/eval/token")
      .send({ diet: "veg", allergens: [], city: "Chennai", budget: 500 });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
  });
});

describe("profile management and user isolation", () => {
  it("supports normal user onboarding and rejects incomplete initial profiles", async () => {
    const { app, sessionCookies } = createInMemoryHarness();
    sessionCookies.set("sess-new", "normal-user-1");

    const initial = await request(app)
      .get("/api/profile")
      .set("Cookie", "better-auth.session_token=sess-new");
    expect(initial.status).toBe(200);
    expect(initial.body.profile).toBeNull();
    expect(initial.body.isComplete).toBe(false);
    expect(initial.body.missingFields).toEqual(["city", "diet", "defaultBudgetInr"]);

    // Partial create missing diet/budget must fail instead of guessing restrictions
    const incomplete = await request(app)
      .patch("/api/profile")
      .set("Cookie", "better-auth.session_token=sess-new")
      .send({ city: "Bengaluru" });
    expect(incomplete.status).toBe(400);
    expect(incomplete.body.error.code).toBe("PROFILE_INCOMPLETE_ON_CREATE");

    // Full initial profile creation succeeds with normalized allergens
    const created = await request(app)
      .patch("/api/profile")
      .set("Cookie", "better-auth.session_token=sess-new")
      .send({
        city: "Bengaluru",
        diet: "veg",
        defaultBudgetInr: 500,
        allergens: ["Peanuts", "Tree Nuts", "peanuts"],
      });
    expect(created.status).toBe(200);
    expect(created.body.isComplete).toBe(true);
    expect(created.body.profile.allergens).toEqual(["peanut", "tree_nut"]);
  });

  it("preserves existing allergens when omitted and clears only on explicit empty array", async () => {
    const { app } = createInMemoryHarness();
    const tok = (
      await request(app)
        .post("/api/eval/token")
        .send({ diet: "veg", allergens: ["peanuts", "dairy"], city: "Hyderabad", budget: 400 })
    ).body.token as string;

    const omitted = await request(app)
      .patch("/api/profile")
      .set("Authorization", `Bearer ${tok}`)
      .send({ address: "12 MG Road" });
    expect(omitted.status).toBe(200);
    expect(omitted.body.profile.allergens).toEqual(["dairy", "peanut"]);
    expect(omitted.body.profile.address).toBe("12 MG Road");

    const cleared = await request(app)
      .patch("/api/profile")
      .set("Authorization", `Bearer ${tok}`)
      .send({ allergens: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.profile.allergens).toEqual([]);
  });

  it("rejects invalid cities, diets, budgets, unpaired coords, and ownership injection", async () => {
    const { app } = createInMemoryHarness();
    const tok = (
      await request(app)
        .post("/api/eval/token")
        .send({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 })
    ).body.token as string;

    for (const badBody of [
      { city: "Atlantis" },
      { diet: "paleo" },
      { defaultBudgetInr: -50 },
      { defaultBudgetInr: 125.5 },
      { lat: 12.97 }, // missing paired lng
      { lat: 200, lng: 77.5 },
      { userId: "victim-user" },
      { ownerId: "victim-user" },
      { role: "admin" },
    ]) {
      const res = await request(app)
        .patch("/api/profile")
        .set("Authorization", `Bearer ${tok}`)
        .send(badBody);
      expect(res.status).toBe(400);
    }
  });

  it("prevents unexpected origins on CORS and auth routes", async () => {
    const { app } = createInMemoryHarness();
    const res = await request(app).get("/health").set("Origin", "https://evil.example.com");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN_ORIGIN");

    const authOrigin = await request(app)
      .post("/api/auth/sign-in/email")
      .set("Origin", "https://evil.example.com")
      .send({ email: "a@example.com", password: "password123" });
    expect(authOrigin.status).toBe(403);
  });

  it("enforces reserved eval email domain check and ownership helper", () => {
    expect(isReservedEvalEmail("eval_123@eval.twiggy-genie.invalid")).toBe(true);
    expect(isReservedEvalEmail("user@example.com")).toBe(false);

    expect(() => assertOwnedByUser({ userId: "user-a", authType: "session" }, "user-b")).toThrow(
      /permission/i,
    );
  });

  it("redacts tokens and auth headers in Pino logger output", () => {
    const spyChunks: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: unknown) => {
      spyChunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const fresh = createLogger("info", false);
      fresh.info(
        {
          req: { headers: { authorization: "Bearer TOP_SECRET_RAW_TOKEN", cookie: "s=SECRET" } },
          token: "RAW_BODY_TOKEN",
          password: "RAW_PASSWORD",
        },
        "auth event",
      );
    } finally {
      process.stdout.write = origWrite;
    }
    const joined = spyChunks.join("");
    expect(joined).not.toContain("TOP_SECRET_RAW_TOKEN");
    expect(joined).not.toContain("RAW_BODY_TOKEN");
    expect(joined).not.toContain("RAW_PASSWORD");
    expect(joined).toContain("[REDACTED]");
  });
});
