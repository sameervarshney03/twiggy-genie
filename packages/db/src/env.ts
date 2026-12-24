import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const thisDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the workspace root directory reliably whether scripts run from
 * repo root, packages/db, compiled dist/, or tsx src/.
 */
export function resolveRepoRoot(startDir: string = thisDir): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return path.resolve(thisDir, "..", "..", "..");
}

let envLoaded = false;

/**
 * Loads the root .env file once without overriding already-set process env vars.
 * Safe to call repeatedly across CLI scripts. Never logs env values.
 */
export function loadRootEnv(override: boolean = false): string {
  const repoRoot = resolveRepoRoot();
  const envPath = path.join(repoRoot, ".env");
  if ((!envLoaded || override) && fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
    envLoaded = true;
  }
  return repoRoot;
}

const postgresUrlSchema = z
  .string()
  .trim()
  .min(1, "Connection URL is required")
  .refine(
    (value) => value.startsWith("postgres://") || value.startsWith("postgresql://"),
    "Connection URL must use postgres:// or postgresql:// scheme",
  );

export const dbEnvSchema = z.object({
  DATABASE_URL: postgresUrlSchema,
  DIRECT_URL: postgresUrlSchema.optional(),
});

export const migrationEnvSchema = z.object({
  DIRECT_URL: postgresUrlSchema,
});

export type DbEnv = z.infer<typeof dbEnvSchema>;
export type MigrationEnv = z.infer<typeof migrationEnvSchema>;

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("; ");
}

export function parseDbEnv(rawEnv: NodeJS.ProcessEnv = process.env): DbEnv {
  const parsed = dbEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new Error(`Invalid database environment configuration: ${formatZodIssues(parsed.error)}`);
  }
  return parsed.data;
}

export function parseMigrationEnv(rawEnv: NodeJS.ProcessEnv = process.env): MigrationEnv {
  const parsed = migrationEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new Error(
      `Invalid migration environment configuration: ${formatZodIssues(parsed.error)}`,
    );
  }
  return parsed.data;
}
