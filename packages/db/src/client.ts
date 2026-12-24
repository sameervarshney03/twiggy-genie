import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg, { type PoolConfig } from "pg";
import { parseDbEnv, parseMigrationEnv } from "./env.js";
import * as schema from "./schema/index.js";

const { Pool } = pg;

export type TwiggyDb = NodePgDatabase<typeof schema>;

export interface DbClientHandle {
  pool: pg.Pool;
  db: TwiggyDb;
  close: () => Promise<void>;
}

const DEFAULT_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;

/**
 * Creates a pooled PostgreSQL connection + Drizzle instance strictly on demand.
 * Module import never opens a socket or requires live credentials.
 * TLS certificate verification is never disabled.
 */
export function createDbPool(connectionString: string, overrides: PoolConfig = {}): pg.Pool {
  const pool = new Pool({
    connectionString,
    max: DEFAULT_POOL_MAX,
    idleTimeoutMillis: DEFAULT_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DEFAULT_CONNECTION_TIMEOUT_MS,
    ...overrides,
  });

  pool.on("error", () => {
    // Callers surface query/transaction failures explicitly via sanitized errors;
    // avoid leaking raw pg error objects containing connection metadata.
  });

  return pool;
}

export function createDbClient(
  connectionString?: string,
  overrides: PoolConfig = {},
): DbClientHandle {
  const url = connectionString ?? parseDbEnv().DATABASE_URL;
  const pool = createDbPool(url, overrides);
  const db = drizzle(pool, { schema });

  return {
    pool,
    db,
    close: async () => {
      await pool.end();
    },
  };
}

/**
 * Creates a single-connection direct client dedicated to migrations/DDL.
 * Always requires DIRECT_URL so DDL never traverses PgBouncer pooling.
 */
export function createMigrationClient(connectionString?: string): DbClientHandle {
  const url = connectionString ?? parseMigrationEnv().DIRECT_URL;
  const pool = createDbPool(url, {
    max: 1,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  });
  const db = drizzle(pool, { schema });

  return {
    pool,
    db,
    close: async () => {
      await pool.end();
    },
  };
}
