# BUILD_LOG.md

Chronological log of actual completed work and executed verification commands. Only genuine timestamps and observed outputs are recorded here.

## 2026-12-24 (IST) — Phase 0: Repository & Dataset Audit

- Inspected repository layout, Git config, `.gitignore`, runtime versions (`Node v22.16.0`, `npm 11.6.2`, `pnpm 10.34.10`, `Git 2.50.0.windows.1`), and `data/raw/`.
- Read `data/raw/README.md` and `data/raw/intents.json`.
- Programmatically analyzed `restaurants.json` (120 rows), `dishes.json` (3,000 rows), and `intents.json` (40 entries).
- Verified 8 prompt-injected restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`), `spice_level: 0` on 430 dishes, missing `fish` allergen tag on 93 `Fish Fry` dishes, missing `"Spice House 7"`, and missing Pune `Paneer Biryani`.
- Read-only phase: zero repository files modified.

## 2026-12-24 (IST) — Phase 1A: Project Foundation & Engineering Setup

- Verified manual Git fix (`27bf51d Initial commit` on `main...origin/main`).
- Updated `.gitignore`, added `.env.example`, `.editorconfig`, `.gitattributes`, `.prettierrc.json`, `.prettierignore`, `eslint.config.mjs`, `vitest.config.ts`, `tsconfig.base.json`, `pnpm-workspace.yaml`, root `package.json`.
- Created `@twiggy/shared` (canonical constants, Zod schemas, `spiceLevelSchema` + `datasetDishSpiceLevelSchema`, `evalProfileInputSchema`, health/error schemas) and buildable `@twiggy/db` stub.
- Created `@twiggy/api` (Express 4, Helmet, CORS, Pino redacting logger, Zod env validation, separated `createApp`/`server.ts`, `GET /health`, JSON 404, JSON 400 invalid JSON handler, graceful shutdown).
- Created `@twiggy/web` (Next.js 15 App Router, React 19, Tailwind CSS v4, system font stack, minimal placeholder page importing `@twiggy/shared`).
- Created Vitest unit/integration tests (`packages/shared/src/schemas.test.ts`, `apps/api/src/app.test.ts`).
- Created documentation: `AGENTS.md`, `PROJECT_CONTEXT.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `BUILD_LOG.md`, `AI_USAGE.md`, `docs/WALKTHROUGH_PREP.md`, `README.md`, `evals/README.md`, `tests/README.md`.
- Verification commands and final results recorded in the Phase 1A delivery report after execution.
