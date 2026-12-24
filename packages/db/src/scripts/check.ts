import { sql } from "drizzle-orm";
import { createDbClient } from "../client.js";
import { loadRootEnv, parseDbEnv, parseMigrationEnv } from "../env.js";
import { getSafeConnectionTarget, sanitizeDbError } from "../errors.js";

/**
 * Safe read-only database connectivity & preflight schema inspection script.
 * Never logs connection URLs, credentials, or secret query parameters.
 */
async function main(): Promise<void> {
  loadRootEnv();
  const { DATABASE_URL } = parseDbEnv();
  const appTarget = getSafeConnectionTarget(DATABASE_URL);
  console.log("Checking DATABASE_URL target:", JSON.stringify(appTarget));

  const appClient = createDbClient(DATABASE_URL, { max: 1 });
  try {
    const versionResult = await appClient.db.execute<{
      current_database: string;
      current_schema: string;
      pg_version: string;
    }>(
      sql`SELECT current_database(), current_schema(), split_part(version(), ' ', 1) || ' ' || split_part(version(), ' ', 2) AS pg_version`,
    );
    const meta = versionResult.rows[0];
    console.log("App connection verified:", JSON.stringify(meta));

    const tablesResult = await appClient.db.execute<{ table_name: string }>(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    const existingTables = tablesResult.rows.map((r) => r.table_name);
    console.log(
      `Existing public tables (${existingTables.length}):`,
      existingTables.length > 0 ? existingTables.join(", ") : "(none)",
    );

    const migTableResult = await appClient.db.execute<{ exists: boolean }>(
      sql`SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations'
      ) AS exists`,
    );
    console.log("Drizzle migrations table exists:", migTableResult.rows[0]?.exists ?? false);
  } finally {
    await appClient.close();
  }

  // Also verify DIRECT_URL separately for migrations without exposing credentials
  const { DIRECT_URL } = parseMigrationEnv();
  const directTarget = getSafeConnectionTarget(DIRECT_URL);
  console.log("Checking DIRECT_URL target:", JSON.stringify(directTarget));

  const directClient = createDbClient(DIRECT_URL, { max: 1 });
  try {
    await directClient.db.execute(sql`SELECT 1 AS ok`);
    console.log("Direct connection verified: ok");
  } finally {
    await directClient.close();
  }
}

main().catch((err) => {
  console.error("db:check failed:", sanitizeDbError(err));
  process.exit(1);
});
