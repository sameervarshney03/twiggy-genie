export const DB_PACKAGE_STATUS = {
  package: "@twiggy/db",
  phase: "1B",
  databaseConfigured: true,
} as const;

export {
  createDbClient,
  createDbPool,
  createMigrationClient,
  type DbClientHandle,
  type TwiggyDb,
} from "./client.js";

export {
  dbEnvSchema,
  loadRootEnv,
  migrationEnvSchema,
  parseDbEnv,
  parseMigrationEnv,
  resolveRepoRoot,
  type DbEnv,
  type MigrationEnv,
} from "./env.js";

export { getSafeConnectionTarget, sanitizeDbError } from "./errors.js";

export * from "./schema/index.js";

// Re-export Drizzle query operators so downstream workspaces share the exact same
// drizzle-orm module instance (avoids pnpm peer-resolution duplicate class mismatches).
export {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";

export {
  loadRawCatalogueFromDisk,
  normalizeDishForComparison,
  normalizeRestaurantForComparison,
  sha256Hex,
  validateCatalogueDataset,
  type DatasetValidationOptions,
  type ValidatedCatalogueDataset,
} from "./validation/dataset.js";
