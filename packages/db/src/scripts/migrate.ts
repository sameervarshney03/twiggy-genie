import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createMigrationClient } from "../client.js";
import { loadRootEnv, parseMigrationEnv, resolveRepoRoot } from "../env.js";
import { getSafeConnectionTarget, sanitizeDbError } from "../errors.js";

/**
 * Applies reviewed SQL migrations using DIRECT_URL (never pooled DATABASE_URL).
 */
async function main(): Promise<void> {
  loadRootEnv();
  const { DIRECT_URL } = parseMigrationEnv();
  const repoRoot = resolveRepoRoot();
  const migrationsFolder = path.join(repoRoot, "packages", "db", "drizzle");

  console.log(
    "Applying Drizzle migrations to:",
    JSON.stringify(getSafeConnectionTarget(DIRECT_URL)),
  );
  console.log("Migrations folder:", migrationsFolder);

  const client = createMigrationClient(DIRECT_URL);
  const start = Date.now();
  try {
    await migrate(client.db, { migrationsFolder });
    console.log(`Migrations applied successfully in ${Date.now() - start}ms`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("db:migrate failed:", sanitizeDbError(err));
  process.exit(1);
});
