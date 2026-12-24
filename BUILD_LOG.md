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

## 2026-12-24 (IST) — Phase 1B: PostgreSQL Data Layer, Drizzle ORM, Migrations & Catalogue Seeding

- Verified repo state (`1185e53` on `main...origin/main`) and presence of local `.env` without reading or printing secret values.
- Installed `drizzle-orm`, `pg`, `dotenv`, `zod@^3.24.4`, `drizzle-kit`, `@types/pg`, and `tsx` in `@twiggy/db`.
- Extended `@twiggy/shared` with `CONFIRMATION_STATUSES`, `EXPECTED_DATASET_COUNTS`, `rawRestaurantSchema`, `rawDishSchema`, `priceInrSchema`, `positiveQuantitySchema`, `ratingSchema`, `latitudeSchema`, `longitudeSchema`, `restaurantIdSchema`, and `dishIdSchema`.
- Implemented `@twiggy/db`: lazy pooled/direct clients, root `.env` loader, sanitized error formatting, Better Auth-compatible tables (`user`, `session`, `account`, `verification`), application & catalogue tables (`user_profiles`, `restaurants`, `dishes`, `eval_tokens`, `carts`, `cart_items`, `order_confirmations`, `orders`, `order_items`), offline dataset validator, and CLI scripts (`db:check`, `db:generate`, `db:migrate`, `db:seed`, `db:verify`, `db:studio`).
- Generated and reviewed SQL migration `packages/db/drizzle/0000_married_jack_murdock.sql` (13 tables, additive DDL only).
- Ran `pnpm db:check` against Neon PostgreSQL 18.7 (0 existing public tables, pooled & direct endpoints verified), applied migration in `5607ms`.
- Ran `pnpm db:seed` twice (`3321ms`, `2982ms`) and `pnpm db:verify` after each run: 120 restaurants, 3,000 dishes, 0 orphan FKs, 0 normalized mismatches, 430 zero-spice dishes, 9 closed restaurants, 8/8 untrusted descriptions preserved by SHA-256 hash.
- Added offline unit tests in `packages/db/src/validation/dataset.test.ts` and updated documentation.

## 2026-12-24 (IST) — Phase 2A: Authentication, User Profiles, Eval Token API & User Isolation

- Installed `better-auth@1.7.32`, `@twiggy/db@workspace:*`, `dotenv`, and `drizzle-orm@^0.45.4` in `@twiggy/api`.
- Verified `better-auth@1.7.32` core table schema programmatically via `getAuthTables` — 100% match with Phase 1B `packages/db/src/schema/auth.ts` (no new migration required).
- Noted peer warning: `better-call@1.4.6` declares `zod@^4.0.0` while workspace pins `zod@3.25.76`.
- Added allergen normalization/deduplication (`packages/shared/src/allergens.ts`), strict `evalProfileInputSchema`, `profileUpdateInputSchema`, `userProfileSchema`, and `profileResponseSchema`.
- Implemented Better Auth integration (mounted at `/api/auth/*` before `express.json()`), reserved-domain signup block (`@eval.twiggy-genie.invalid`), opaque CSPRNG SHA-256 hashed eval token service (atomic transaction), profile service (explicit projections, allergen preservation, coordinate pairing, completeness), unified `requireAuth` middleware (no invalid-bearer fallback, conflicting credential rejection), IP rate limiter (`120/min`), and `POST /api/eval/token` + `GET/PATCH /api/profile` routes.
- Added offline unit/HTTP tests (`apps/api/src/auth/auth.test.ts`) and isolated live PostgreSQL integration test harness (`apps/api/src/integration/auth-flow.integration.test.ts`).
- Updated docs (`README.md`, `PROJECT_CONTEXT.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `BUILD_LOG.md`, `AI_USAGE.md`, `docs/WALKTHROUGH_PREP.md`, `.env.example`).
