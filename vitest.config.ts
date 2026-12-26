import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@twiggy/shared": path.resolve(rootDir, "packages/shared/src/index.ts"),
      "@twiggy/db": path.resolve(rootDir, "packages/db/src/index.ts"),
      zod: path.resolve(rootDir, "apps/api/node_modules/zod"),
    },
  },
  test: {
    environment: "node",
    include: [
      "packages/**/src/**/*.test.ts",
      "apps/**/src/**/*.test.ts",
      "evals/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**", "**/*.integration.test.ts"],
    restoreMocks: true,
    clearMocks: true,
  },
});
