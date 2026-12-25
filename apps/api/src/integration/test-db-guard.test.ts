import { describe, expect, it } from "vitest";
import {
  assertIsolatedTestDatabaseUrl,
  isSamePostgresEndpoint,
  normalizePostgresEndpoint,
} from "./test-db-guard.js";

describe("integration test database isolation guard", () => {
  it("normalizes Neon pooled and direct hostnames to the same endpoint", () => {
    const pooled = normalizePostgresEndpoint(
      "postgresql://u:p@ep-alpha-123-pooler.c-7.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
    );
    const direct = normalizePostgresEndpoint(
      "postgresql://u:p@ep-alpha-123.c-7.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
    );
    expect(pooled.isPooledHost).toBe(true);
    expect(direct.isPooledHost).toBe(false);
    expect(isSamePostgresEndpoint(pooled, direct)).toBe(true);
  });

  it("refuses missing TEST_DATABASE_URL instead of falling back to DATABASE_URL", () => {
    expect(() =>
      assertIsolatedTestDatabaseUrl({
        DATABASE_URL: "postgresql://u:p@ep-prod.c-7.aws.neon.tech/neondb",
      }),
    ).toThrow(/TEST_DATABASE_URL is required/i);
  });

  it("refuses pooled TEST_DATABASE_URL aliasing direct DATABASE_URL or DIRECT_URL", () => {
    expect(() =>
      assertIsolatedTestDatabaseUrl({
        DATABASE_URL: "postgresql://u:p@ep-prod-pooler.c-7.aws.neon.tech/neondb",
        TEST_DATABASE_URL: "postgresql://u:p@ep-prod.c-7.aws.neon.tech/neondb",
      }),
    ).toThrow(/same underlying database endpoint as DATABASE_URL/i);

    expect(() =>
      assertIsolatedTestDatabaseUrl({
        DIRECT_URL: "postgresql://u:p@ep-prod.c-7.aws.neon.tech/neondb",
        TEST_DATABASE_URL: "postgresql://u:p@ep-prod-pooler.c-7.aws.neon.tech/neondb",
      }),
    ).toThrow(/same underlying database endpoint as DIRECT_URL/i);
  });

  it("never leaks credentials in thrown errors", () => {
    expect(() =>
      assertIsolatedTestDatabaseUrl({
        DATABASE_URL: "postgresql://secretUser:secretPass@ep-prod.c-7.aws.neon.tech/neondb",
        TEST_DATABASE_URL: "postgresql://testUser:testPass@ep-prod-pooler.c-7.aws.neon.tech/neondb",
      }),
    ).toThrow(expect.not.stringContaining("testPass"));
  });

  it("rejects malformed or non-postgres TEST_DATABASE_URL", () => {
    expect(() => assertIsolatedTestDatabaseUrl({ TEST_DATABASE_URL: "not-a-url" })).toThrow(
      /malformed/i,
    );
    expect(() =>
      assertIsolatedTestDatabaseUrl({ TEST_DATABASE_URL: "mysql://u:p@localhost/testdb" }),
    ).toThrow(/postgres/i);
  });

  it("accepts a distinct Neon testing branch endpoint", () => {
    const testUrl =
      "postgresql://u:p@ep-test-branch-pooler.c-7.aws.neon.tech/neondb?sslmode=require";
    expect(
      assertIsolatedTestDatabaseUrl({
        DATABASE_URL: "postgresql://u:p@ep-prod-pooler.c-7.aws.neon.tech/neondb?sslmode=require",
        DIRECT_URL: "postgresql://u:p@ep-prod.c-7.aws.neon.tech/neondb?sslmode=require",
        TEST_DATABASE_URL: testUrl,
      }),
    ).toBe(testUrl);
  });
});
