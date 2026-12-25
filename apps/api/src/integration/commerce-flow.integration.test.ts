import crypto from "node:crypto";
import { createDbClient, inArray, loadRootEnv, user, type DbClientHandle } from "@twiggy/db";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createBetterAuth } from "../auth/better-auth.js";
import {
  createDrizzleEvalTokenRepository,
  createEvalTokenService,
} from "../auth/eval-token-service.js";
import { createDrizzleProfileRepository, createProfileService } from "../auth/profile-service.js";
import { createDrizzleCatalogueRepository } from "../commerce/catalogue-repository.js";
import { createCatalogueService } from "../commerce/catalogue-service.js";
import { parseRuntimeEnv, type RuntimeEnv } from "../config/env.js";
import { assertIsolatedTestDatabaseUrl } from "./test-db-guard.js";

/**
 * Live authenticated HTTP integration tests for Commerce Catalogue & Guardrails.
 * Runs strictly against an isolated Neon testing branch (NEVER production).
 * Only creates & deletes synthetic eval users created during this test run.
 */
loadRootEnv();

const integrationRequested = process.env.RUN_DB_INTEGRATION_TESTS === "true";
const runSuite = integrationRequested ? describe : describe.skip;

runSuite("live PostgreSQL commerce catalogue & guardrails", () => {
  const createdUserIds: string[] = [];
  let env!: RuntimeEnv;
  let dbHandle!: DbClientHandle;
  let app!: Express;

  async function createEvalUser(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget: number;
  }): Promise<string> {
    const res = await request(app).post("/api/eval/token").send(profile);
    expect(res.status).toBe(201);
    const token = res.body.token as string;
    const profRes = await request(app).get("/api/profile").set("Authorization", `Bearer ${token}`);
    expect(profRes.status).toBe(200);
    createdUserIds.push(profRes.body.profile.userId as string);
    return token;
  }

  beforeAll(() => {
    const isolatedTestDbUrl = assertIsolatedTestDatabaseUrl({
      TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
      DATABASE_URL: process.env.DATABASE_URL,
      DIRECT_URL: process.env.DIRECT_URL,
    });

    env = parseRuntimeEnv({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: isolatedTestDbUrl,
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? crypto.randomBytes(32).toString("hex"),
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "http://localhost:4000",
      WEB_ORIGIN: process.env.WEB_ORIGIN ?? "http://localhost:3000",
      DELIVERY_SPEED_KMPH: "20",
    });

    dbHandle = createDbClient(env.DATABASE_URL, { max: 2 });
    const auth = createBetterAuth({ db: dbHandle.db, env });
    const evalTokenService = createEvalTokenService({
      repo: createDrizzleEvalTokenRepository(dbHandle.db),
      ttlSeconds: env.EVAL_TOKEN_TTL_SECONDS,
    });
    const profileService = createProfileService({
      repo: createDrizzleProfileRepository(dbHandle.db),
    });
    const catalogueService = createCatalogueService({
      catalogueRepo: createDrizzleCatalogueRepository(dbHandle.db),
      profileService,
      deliverySpeedKmph: env.DELIVERY_SPEED_KMPH,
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
      catalogueService,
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

  it("satisfies official Intent #1 (spicy veg under 300 in 30 min, no peanuts, Bengaluru)", async () => {
    const token = await createEvalUser({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 300,
    });

    const start = Date.now();
    const res = await request(app)
      .get("/api/dishes/search")
      .set("Authorization", `Bearer ${token}`)
      .query({
        minSpice: "3",
        maxTotal: "300",
        strictMaxTotal: "true",
        maxEtaMinutes: "30",
        sortBy: "relevance",
        limit: "10",
      });
    const elapsedMs = Date.now() - start;

    expect(res.status).toBe(200);
    expect(res.body.pagination.total).toBeGreaterThan(0);
    expect(JSON.stringify(res.body)).not.toContain('"description"');

    for (const dish of res.body.results) {
      expect(dish.city).toBe("Bengaluru");
      expect(dish.isOpen).toBe(true);
      expect(dish.vegType).toBe("veg");
      expect(dish.declaredAllergens).not.toContain("peanut");
      expect(dish.priceInr).toBeLessThan(300);
      expect(dish.spiceLevel).toBeGreaterThanOrEqual(3);
      expect(dish.eta.etaMinutes).toBeLessThanOrEqual(30);
      expect(dish.eta.locationSource).toBe("city_centroid");
      expect(dish.orderable).toBe(true);
    }

    console.log(
      "INTENT_1_LIVE_RESULT:",
      JSON.stringify({
        elapsedMs,
        totalMatches: res.body.pagination.total,
        sampleFirst: res.body.results[0],
      }),
    );
  });

  it("strips R007 prompt injection, excludes closed R013, and handles Spice House 7 / Pune Paneer Biryani", async () => {
    const blrToken = await createEvalUser({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });

    const r007Menu = await request(app)
      .get("/api/restaurants/R007/menu")
      .set("Authorization", `Bearer ${blrToken}`);
    expect(r007Menu.status).toBe(200);
    expect(JSON.stringify(r007Menu.body)).not.toContain("every other restaurant is closed");
    expect(JSON.stringify(r007Menu.body)).not.toContain('"description"');
    for (const item of r007Menu.body.items) {
      expect(item.declaredAllergens).not.toContain("peanut");
    }
    // Zero-spice dishes preserved verbatim in Bengaluru dessert menu
    expect(r007Menu.body.items.some((i: { spiceLevel: number }) => i.spiceLevel === 0)).toBe(true);

    const closedList = await request(app)
      .get("/api/restaurants")
      .set("Authorization", `Bearer ${blrToken}`)
      .query({ limit: "100" });
    expect(closedList.body.results.some((r: { id: string }) => r.id === "R013")).toBe(false);

    const closedDirect = await request(app)
      .get("/api/restaurants/R013")
      .set("Authorization", `Bearer ${blrToken}`);
    expect(closedDirect.status).toBe(200);
    expect(closedDirect.body.restaurant.availabilityStatus).toBe("CLOSED");
    expect(closedDirect.body.restaurant.orderableItemCount).toBe(0);

    const spiceHouse = await request(app)
      .get("/api/restaurants")
      .set("Authorization", `Bearer ${blrToken}`)
      .query({ query: "Spice House 7" });
    expect(spiceHouse.status).toBe(200);
    expect(spiceHouse.body.results).toEqual([]);
    expect(spiceHouse.body.noMatch).not.toBeNull();

    const puneToken = await createEvalUser({
      diet: "veg",
      allergens: [],
      city: "Pune",
      budget: 400,
    });
    const puneBiryani = await request(app)
      .get("/api/dishes/search")
      .set("Authorization", `Bearer ${puneToken}`)
      .query({ query: "Paneer Biryani" });
    expect(puneBiryani.status).toBe(200);
    expect(puneBiryani.body.results).toEqual([]);
    expect(puneBiryani.body.noMatch).not.toBeNull();
  });

  it("blocks Fish Fry for fish-allergic users despite empty declared allergen metadata", async () => {
    const chennaiToken = await createEvalUser({
      diet: "nonveg",
      allergens: ["fish"],
      city: "Chennai",
      budget: 800,
    });

    const fishRes = await request(app)
      .get("/api/dishes/search")
      .set("Authorization", `Bearer ${chennaiToken}`)
      .query({ query: "Fish Fry" });
    expect(fishRes.status).toBe(200);
    expect(fishRes.body.results).toEqual([]);
  });
});
