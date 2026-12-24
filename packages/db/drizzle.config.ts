import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { defineConfig } from "drizzle-kit";

const dbPackageDir = path.dirname(fileURLToPath(import.meta.url));
const repoRootDir = path.resolve(dbPackageDir, "..", "..");

dotenv.config({ path: path.join(repoRootDir, ".env") });

const directUrl = process.env.DIRECT_URL;
if (!directUrl && process.argv.includes("migrate")) {
  throw new Error("DIRECT_URL must be configured in the root .env file for migrations.");
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    url: directUrl ?? "",
  },
  strict: true,
  verbose: true,
});
