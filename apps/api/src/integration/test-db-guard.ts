export interface NormalizedDbEndpoint {
  normalizedHost: string;
  port: string;
  database: string;
  isPooledHost: boolean;
}

/**
 * Parses and normalizes a PostgreSQL connection URL so Neon pooled and direct
 * hostnames for the same underlying branch/endpoint compare equal.
 * Never returns credentials or full URLs.
 */
export function normalizePostgresEndpoint(connectionUrl: string): NormalizedDbEndpoint {
  let parsed: URL;
  try {
    parsed = new URL(connectionUrl.trim());
  } catch {
    throw new Error("Database connection URL is malformed.");
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("Database connection URL must use postgres:// or postgresql:// scheme.");
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) {
    throw new Error("Database connection URL is missing a hostname.");
  }

  // Neon pooled endpoints append `-pooler` before the region domain segment.
  const normalizedHost = rawHost.replace(/-pooler(?=\.)/, "");
  const port = parsed.port || "5432";
  const database = parsed.pathname.replace(/^\/+/, "").toLowerCase();
  if (!database) {
    throw new Error("Database connection URL is missing a database name.");
  }

  return {
    normalizedHost,
    port,
    database,
    isPooledHost: rawHost.includes("-pooler."),
  };
}

export function isSamePostgresEndpoint(a: NormalizedDbEndpoint, b: NormalizedDbEndpoint): boolean {
  return a.normalizedHost === b.normalizedHost && a.port === b.port && a.database === b.database;
}

/**
 * Strict safety gate for mutating database integration tests.
 *
 * Rules:
 * - Never falls back to DATABASE_URL.
 * - Requires an explicit, valid TEST_DATABASE_URL.
 * - Compares normalized (host without `-pooler`, port, database) against both
 *   DATABASE_URL and DIRECT_URL to prevent pooled/direct aliasing to production.
 * - Never includes credentials or raw URLs in thrown error messages.
 */
export function assertIsolatedTestDatabaseUrl(env: {
  TEST_DATABASE_URL?: string;
  DATABASE_URL?: string;
  DIRECT_URL?: string;
}): string {
  const testUrl = env.TEST_DATABASE_URL?.trim();
  if (!testUrl) {
    throw new Error(
      "Refusing to run DB integration tests: TEST_DATABASE_URL is required (automatic fallback to DATABASE_URL is disabled).",
    );
  }

  let testEndpoint: NormalizedDbEndpoint;
  try {
    testEndpoint = normalizePostgresEndpoint(testUrl);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Invalid URL";
    throw new Error(`Invalid TEST_DATABASE_URL: ${reason}`);
  }

  if (env.DATABASE_URL?.trim()) {
    const appEndpoint = normalizePostgresEndpoint(env.DATABASE_URL);
    if (isSamePostgresEndpoint(testEndpoint, appEndpoint)) {
      throw new Error(
        `Refusing to run DB integration tests: TEST_DATABASE_URL targets the same underlying database endpoint as DATABASE_URL (${testEndpoint.normalizedHost}:${testEndpoint.port}/${testEndpoint.database}).`,
      );
    }
  }

  if (env.DIRECT_URL?.trim()) {
    const directEndpoint = normalizePostgresEndpoint(env.DIRECT_URL);
    if (isSamePostgresEndpoint(testEndpoint, directEndpoint)) {
      throw new Error(
        `Refusing to run DB integration tests: TEST_DATABASE_URL targets the same underlying database endpoint as DIRECT_URL (${testEndpoint.normalizedHost}:${testEndpoint.port}/${testEndpoint.database}).`,
      );
    }
  }

  return testUrl;
}
