import crypto from "node:crypto";
import {
  account,
  createDbClient,
  eq,
  evalTokens,
  inArray,
  loadRootEnv,
  user,
  userProfiles,
  type DbClientHandle,
} from "@twiggy/db";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createBetterAuth } from "../auth/better-auth.js";
import {
  createDrizzleEvalTokenRepository,
  createEvalTokenService,
  type EvalTokenService,
} from "../auth/eval-token-service.js";
import { createDrizzleProfileRepository, createProfileService } from "../auth/profile-service.js";
import { hashBearerToken } from "../auth/token-crypto.js";
import { parseRuntimeEnv, type RuntimeEnv } from "../config/env.js";

/**
 * Live PostgreSQL authentication integration harness.
 *
 * SAFETY GUARD: Skips cleanly unless RUN_DB_INTEGRATION_TESTS=true AND an
 * explicit TEST_DATABASE_URL (or ALLOW_INTEGRATION_CLEANUP_ON_DATABASE_URL=true)
 * is provided. Only deletes the exact synthetic user IDs created during this test run.
 * NEVER truncates or modifies catalogue tables.
 */
loadRootEnv();

const shouldRun = process.env.RUN_DB_INTEGRATION_TESTS === "true";
const testDbUrl =
  process.env.TEST_DATABASE_URL ||
  (process.env.ALLOW_INTEGRATION_CLEANUP_ON_DATABASE_URL === "true"
    ? process.env.DATABASE_URL
    : undefined);

const runSuite = shouldRun && Boolean(testDbUrl) ? describe : describe.skip;

runSuite("live PostgreSQL authentication & isolation flows", () => {
  const createdUserIds: string[] = [];
  let env!: RuntimeEnv;
  let dbHandle!: DbClientHandle;
  let evalTokenService!: EvalTokenService;
  let app!: Express;

  beforeAll(() => {
    env = parseRuntimeEnv({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: testDbUrl,
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? crypto.randomBytes(32).toString("hex"),
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "http://localhost:4000",
      WEB_ORIGIN: process.env.WEB_ORIGIN ?? "http://localhost:3000",
    });

    dbHandle = createDbClient(env.DATABASE_URL, { max: 2 });
    const auth = createBetterAuth({ db: dbHandle.db, env });
    evalTokenService = createEvalTokenService({
      repo: createDrizzleEvalTokenRepository(dbHandle.db),
      ttlSeconds: env.EVAL_TOKEN_TTL_SECONDS,
    });
    const profileService = createProfileService({
      repo: createDrizzleProfileRepository(dbHandle.db),
    });

    app = createApp({
      env,
      authHandler: toNodeHandler(auth),
      getSession: async (req) => {
        const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
        return session ? { userId: session.user.id } : null;
      },
      evalTokenService,
      profileService,
    });
  });

  afterAll(async () => {
    if (!dbHandle) return;
    try {
      if (createdUserIds.length > 0) {
        await dbHandle.db.delete(user).where(inArray(user.id, createdUserIds));
      }
    } finally {
      await dbHandle.close();
    }
  });

  it("runs Better Auth signup, duplicate rejection, login, session, profile, logout, and reserved-domain block", async () => {
    const email = `integration-${crypto.randomUUID()}@example.com`;
    const password = `StrongPass-${crypto.randomBytes(6).toString("hex")}!`;

    const reserved = await request(app)
      .post("/api/auth/sign-up/email")
      .set("Origin", env.WEB_ORIGIN)
      .send({ name: "Claim Attempt", email: "eval_fake@eval.twiggy-genie.invalid", password });
    expect(reserved.status).toBeGreaterThanOrEqual(400);

    const signup = await request(app)
      .post("/api/auth/sign-up/email")
      .set("Origin", env.WEB_ORIGIN)
      .send({ name: "Integration User", email, password });
    expect(signup.status).toBe(200);
    const userId = signup.body.user.id as string;
    createdUserIds.push(userId);

    const dup = await request(app)
      .post("/api/auth/sign-up/email")
      .set("Origin", env.WEB_ORIGIN)
      .send({ name: "Duplicate User", email, password });
    expect(dup.status).toBeGreaterThanOrEqual(400);

    const badLogin = await request(app)
      .post("/api/auth/sign-in/email")
      .set("Origin", env.WEB_ORIGIN)
      .send({ email, password: "wrong-password" });
    expect(badLogin.status).toBeGreaterThanOrEqual(400);

    const login = await request(app)
      .post("/api/auth/sign-in/email")
      .set("Origin", env.WEB_ORIGIN)
      .send({ email, password });
    expect(login.status).toBe(200);
    const cookies = login.headers["set-cookie"] as string[] | undefined;
    expect(cookies && cookies.length > 0).toBe(true);
    const cookieHeader = (cookies ?? []).map((c) => c.split(";")[0]).join("; ");

    const sess = await request(app).get("/api/auth/get-session").set("Cookie", cookieHeader);
    expect(sess.status).toBe(200);
    expect(sess.body.user.id).toBe(userId);

    const beforeProfile = await request(app).get("/api/profile").set("Cookie", cookieHeader);
    expect(beforeProfile.status).toBe(200);
    expect(beforeProfile.body.isComplete).toBe(false);

    const updated = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookieHeader)
      .send({ city: "Bengaluru", diet: "veg", defaultBudgetInr: 600, allergens: ["peanuts"] });
    expect(updated.status).toBe(200);
    expect(updated.body.profile.userId).toBe(userId);
    expect(updated.body.profile.allergens).toEqual(["peanut"]);

    const logout = await request(app)
      .post("/api/auth/sign-out")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", cookieHeader);
    expect(logout.status).toBe(200);

    const afterLogout = await request(app).get("/api/profile").set("Cookie", cookieHeader);
    expect(afterLogout.status).toBe(401);
  });

  it("provisions isolated eval users atomically with hashed tokens and no password credentials", async () => {
    const payload = { diet: "eggetarian", allergens: ["tree nuts"], city: "Mumbai", budget: 750 };
    const r1 = await request(app).post("/api/eval/token").send(payload);
    const r2 = await request(app).post("/api/eval/token").send(payload);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const t1 = r1.body.token as string;
    const t2 = r2.body.token as string;

    const p1 = await request(app).get("/api/profile").set("Authorization", `Bearer ${t1}`);
    const p2 = await request(app).get("/api/profile").set("Authorization", `Bearer ${t2}`);
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);

    const u1 = p1.body.profile.userId as string;
    const u2 = p2.body.profile.userId as string;
    createdUserIds.push(u1, u2);
    expect(u1).not.toBe(u2);

    const [rawMatch] = await dbHandle.db
      .select({ id: evalTokens.id })
      .from(evalTokens)
      .where(eq(evalTokens.tokenHash, t1));
    expect(rawMatch).toBeUndefined();

    const [hashMatch] = await dbHandle.db
      .select({ id: evalTokens.id, userId: evalTokens.userId })
      .from(evalTokens)
      .where(eq(evalTokens.tokenHash, hashBearerToken(t1)));
    expect(hashMatch?.userId).toBe(u1);

    const accounts = await dbHandle.db
      .select({ id: account.id })
      .from(account)
      .where(eq(account.userId, u1));
    expect(accounts.length).toBe(0);

    await evalTokenService.revokeToken(hashMatch!.id, u1);
    const revoked = await request(app).get("/api/profile").set("Authorization", `Bearer ${t1}`);
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe("TOKEN_REVOKED");

    const stillValid = await request(app).get("/api/profile").set("Authorization", `Bearer ${t2}`);
    expect(stillValid.status).toBe(200);

    const [dbProf] = await dbHandle.db
      .select({ allergens: userProfiles.allergens })
      .from(userProfiles)
      .where(eq(userProfiles.userId, u2));
    expect(dbProf?.allergens).toEqual(["tree_nut"]);
  });
});
