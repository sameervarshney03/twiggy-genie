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
- Fixed 3 real bugs caught during verification:
  1. Re-exported Drizzle query operators (`and`, `asc`, `desc`, `eq`, `inArray`, `sql`) from `@twiggy/db` to eliminate duplicate pnpm `drizzle-orm` instance type mismatches in `@twiggy/api`.
  2. Expanded Pino redaction paths in `apps/api/src/config/logger.ts` to redact both top-level keys (`token`, `password`, etc.) and nested paths (`*.token`, `*.password`, etc.).
  3. Moved integration test setup inside `beforeAll` so `pnpm test:integration` skips cleanly when disabled instead of throwing at module load time.
- Committed as `88b2931` (`feat(auth): implement authentication and evaluation token foundation with integration tests pending`).

## 2026-12-25 (IST) — Phase 2A Independent Review, Safety Hardening & Verification

- Resumed Phase 2A verification in Antigravity after server restart / quota reset (no Codex edits occurred).
- Reviewed Better Auth Express 4 mounting order, cookie config, origin validation, token crypto, profile partial update logic, `requireAuth` no-fallback/conflict behavior, and Pino redaction.
- Hardened `apps/api/src/integration/auth-flow.integration.test.ts` with `apps/api/src/integration/test-db-guard.ts`: removed `ALLOW_INTEGRATION_CLEANUP_ON_DATABASE_URL` fallback to `DATABASE_URL`, added normalized Neon endpoint comparison (stripping `-pooler.` suffix, normalizing port and database name) against both `DATABASE_URL` and `DIRECT_URL`, and enforced loud failure when `RUN_DB_INTEGRATION_TESTS=true` without a distinct `TEST_DATABASE_URL`.
- Added 6 offline unit tests in `apps/api/src/integration/test-db-guard.test.ts`.
- Verified `.env` safely (keys & normalized hostnames only; zero secret values read/printed): `RUN_DB_INTEGRATION_TESTS` and `TEST_DATABASE_URL` were not yet configured during the automated check, so live DB integration tests waited for manual branch setup.
- Updated stale status notes in `README.md`, `ARCHITECTURE.md`, `PROJECT_CONTEXT.md`, `AI_USAGE.md`, and `docs/WALKTHROUGH_PREP.md`.

## 2026-12-25 (IST) — Phase 2A Live Integration Tests Passed (Manual Run on Isolated Neon Branch)

- Developer manually ran `pnpm test:integration` against an isolated Neon testing branch:
  - `Better Auth signup, duplicate rejection, login, session, profile, logout, and reserved-domain block`: **PASSED (`3396ms`)**
  - `Isolated evaluation user provisioning with hashed tokens and no password credentials`: **PASSED (`1608ms`)**
  - Summary: **1 test file passed, 2 tests passed, 0 skipped (`7.71s`)**.
- Phase 2A authentication implementation and existing integration tests are now complete.
- Known issue retained: `better-call@1.4.6` declares peer `zod@^4.0.0` while workspace pins `zod@3.25.76`; passing these 2 integration tests does not rule out all possible compatibility edge cases.

## 2026-12-25 (IST) — Phase 2B: Commerce Catalogue API, Deterministic Search Engine, ETA & Guardrails

- Added centralized deterministic guardrail policy (`packages/shared/src/guardrails.ts`), Haversine ETA & city-centroid helpers (`packages/shared/src/eta.ts`), and strict query + allowlisted output DTO schemas (`packages/shared/src/commerce-schemas.ts`).
- Re-exported `gt`, `gte`, `ilike`, `lt`, `lte`, `or` from `@twiggy/db` to maintain a single workspace `drizzle-orm` instance.
- Implemented `catalogue-repository.ts` (single JOIN query, cached city centroids, zero N+1, **omits `restaurants.description` from SQL SELECT**), `catalogue-service.ts` (same-dish matching, strict city isolation, closed restaurant handling, deterministic lexicographic ranking, honest no-match + safe alternatives), and thin authenticated REST routes (`GET /api/restaurants`, `GET /api/restaurants/:restaurantId`, `GET /api/restaurants/:restaurantId/menu`, `GET /api/dishes/search`).
- Added comprehensive offline tests (`packages/shared/src/guardrails.test.ts`, `apps/api/src/commerce/commerce.test.ts`) and guarded live PostgreSQL commerce integration tests (`apps/api/src/integration/commerce-flow.integration.test.ts`).
- Verification results:
  - `pnpm format:check`: passed (`All matched files use Prettier code style!`).
  - `pnpm typecheck`: passed across all 4 packages.
  - `pnpm test`: **7 test files passed, 83/83 offline tests passed** (`2.35s`).
  - `pnpm test:integration` (isolated Neon branch): **2 test files passed, 5/5 live tests passed, 0 skipped** (`23.42s`).
    - Official Intent #1 live query: **`totalMatches: 6`**, `elapsedMs: 540ms`, top match `D2114` (`Mysore Masala Dosa (Regular)` at `R085 Sweet Corner 85`, `₹272`, `spiceLevel: 4`, `etaMinutes: 19` from `city_centroid`).
  - `pnpm build`: passed across all 4 packages.
  - `pnpm db:verify`: passed (`120` restaurants, `3,000` dishes, `9` closed, `430` zero-spice, `0` mismatches).
  - Removed unused `DatasetCity` type import in `catalogue-service.ts` caught by ESLint, then re-verified lint/typecheck/build clean.
- Committed as `0bc5277`.

## 2026-12-25 (IST) — Phase 2C: Cart Management, Two-Round Confirmation, Transactional Checkout & Order Lifecycle

- Added minimal additive schema migration `packages/db/drizzle/0001_low_electro.sql` (`carts.active_constraints`, `order_confirmations.round`, `order_confirmations.parent_confirmation_id`, CHECK `round IN (1, 2)`); applied to **isolated Neon testing branch only** (production DB migration pending manual run).
- Added strict shared contracts (`packages/shared/src/order-schemas.ts`), persistent constraint merging (`constraints.ts`), restart-safe lifecycle simulator (`order-lifecycle.ts`), transactional `CartService` (`cart-service.ts`), transactional `CheckoutOrderService` (`checkout-order-service.ts`), and thin REST routes (`routes/orders.ts`).
- Added offline unit tests (`apps/api/src/commerce/cart-order-unit.test.ts`) and live PostgreSQL integration + concurrency tests (`apps/api/src/integration/cart-checkout-flow.integration.test.ts`).
- Corrected stale Phase 2B review wording in `AI_USAGE.md`.
- Verification results:
  - `pnpm format:check`: passed (`All matched files use Prettier code style!`).
  - `pnpm typecheck`: passed across all 4 packages.
  - `pnpm test`: **8 test files passed, 91/91 offline tests passed** (`2.70s`).
  - `pnpm test:integration` (isolated Neon branch, migration `0001` applied): **3 test files passed, 9/9 live tests passed, 0 skipped** (`70.92s`).
    - Smoke flow: `D2114 × 2 = ₹544`, `PLACED → ACCEPTED → CANCELLED`, immutable snapshot verified.
    - High-value flow: `D0001 × 6 = ₹2,058`, round 1 `409` challenge (0 orders), round 2 `201` (1 order), late cancel in `PREPARING` `409`.
    - Concurrency: concurrent cart creates → `1` row, concurrent checkouts on 1 confirmation → `[201, 409]` / `1` order, concurrent cancels → `[200, 200]`.
  - `pnpm build`: passed across all 4 packages.
  - `pnpm db:verify`: passed on production DB (`120` restaurants, `3,000` dishes, `9` closed, `430` zero-spice, `0` mismatches; production DB still at migration `0000` until user runs `pnpm db:migrate`).
  - Removed unused `dishes` import in `checkout-order-service.ts` caught by ESLint, then re-verified lint/typecheck/build clean.

## 2026-12-25 (IST) — Phase 3: Authenticated Remote MCP Server (`/mcp`)

- Checked primary DB read-only: confirmed both migrations (`0000` and `0001_low_electro.sql`) and all Phase 2C columns (`carts.active_constraints`, `order_confirmations.round`, `order_confirmations.parent_confirmation_id`) are applied on `DATABASE_URL`.
- Installed `@modelcontextprotocol/sdk@1.32.3` in `@twiggy/api` (peer `zod: ^3.25 || ^4.0` — compatible with workspace `zod@3.25.76`).
- Implemented stateless Streamable HTTP MCP layer reusing existing Phase 2B/2C services:
  - `apps/api/src/mcp/mcp-schemas.ts` — strict Zod `.strict()` input schemas and flat object output schemas for exactly the 8 mandated tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
  - `apps/api/src/mcp/mcp-errors.ts` — sanitized `HttpError` and `INTERNAL_ERROR` formatting (zero stack/SQL/token leaks).
  - `apps/api/src/mcp/mcp-server.ts` — per-request `McpServer` bound to verified `auth.userId`, accurate annotations (`preview_order` has `readOnlyHint: false`), multiplexed `add_to_cart` modes (`add`/`set`/`replace`/`remove`/`clear`), lossless `ADDITIONAL_CONFIRMATION_REQUIRED` round-2 challenge in `place_order`.
  - `apps/api/src/mcp/mcp-router.ts` — bearer-only auth (`401` + `WWW-Authenticate: Bearer`, zero cookie fallback), `Origin` allowlist (`403`), `405` on `GET`/`DELETE`, `delete req.auth` isolation before handing request to SDK transport, transport/server cleanup on `res.close`.
  - `apps/api/src/mcp/smoke.ts` + root `pnpm mcp:smoke` script (guarded by `assertIsolatedTestDatabaseUrl`).
  - Wired `/mcp` and MCP CORS headers (`Mcp-Session-Id`, `MCP-Protocol-Version`, `Last-Event-ID`, `WWW-Authenticate`) in `apps/api/src/app.ts` and logged `mcpEndpoint: "/mcp"` in `apps/api/src/server.ts`.
- Added offline tests (`apps/api/src/mcp/mcp-unit.test.ts`, 6 tests) and live SDK end-to-end integration tests (`apps/api/src/integration/mcp-flow.integration.test.ts`, Scenarios A–G, 7 tests).
- Created `docs/MCP_CONTRACT.md` and `docs/MCP_SETUP.md`; updated `README.md`, `PROJECT_CONTEXT.md`, `ARCHITECTURE.md`, `DECISIONS.md` (ADRs 027–029), `docs/WALKTHROUGH_PREP.md` (13 MCP walkthrough Q&As), `BUILD_LOG.md`, and `AI_USAGE.md`.
- Verification results:
  - `pnpm typecheck`: exited `0` across all 4 packages.
  - `pnpm test`: **9 test files passed, 97/97 offline tests passed** (`3.28s`).
  - `pnpm test:integration` (isolated Neon branch): **4 test files passed, 16/16 live tests passed, 0 skipped** (`126.27s`), including all 7 MCP Scenarios A–G (`54469ms`) over real `StreamableHTTPClientTransport`.
  - `pnpm mcp:smoke` (isolated Neon branch): **passed** (`toolsCount: 8`, `searchMatches: 18`, `standardOrderStatus: "ORDER_CREATED"`, `standardCancelStatus: "CANCELLED"`, `highValueTotalInr: 2058`, `highValueRound1Status: "ADDITIONAL_CONFIRMATION_REQUIRED"`, `highValueRound1OrderCreated: false`, `highValueRound2Status: "ORDER_CREATED"`, `highValueRound2OrderCreated: true`).
  - Format, lint, build, `db:verify`, and `git status` recorded after final check.
