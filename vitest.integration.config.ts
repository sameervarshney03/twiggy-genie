import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@twiggy/shared": path.resolve(rootDir, "packages/shared/src/index.ts"),
      "@twiggy/db": path.resolve(rootDir, "packages/db/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["apps/**/src/**/*.integration.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    restoreMocks: true,
    clearMocks: true,
  },
});
