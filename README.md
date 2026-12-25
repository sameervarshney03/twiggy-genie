# Twiggy Genie

AI-powered food ordering platform built for the AccioJob / India AI Open (Round 2) hackathon.

## Current Status — Phase 3 (Authenticated Remote MCP Server Implemented)

Implemented and verified so far:

- pnpm monorepo workspace (`@twiggy/shared`, `@twiggy/db`, `@twiggy/api`, `@twiggy/web`)
- Shared domain constants, allergen normalization, catalogue schemas, guardrails, ETA, and Zod contracts (`packages/shared`)
- Neon PostgreSQL 18.7 data layer with Drizzle ORM, 13 tables, reviewed SQL migrations (`0000_married_jack_murdock.sql` and `0001_low_electro.sql` — both verified applied on primary & testing databases), pooled/direct clients, idempotent transactional seeder, and full SHA-256 catalogue verifier (`packages/db`)
- Seeded & verified official catalogue: **120 restaurants** (`R001`–`R120`), **3,000 dishes** (`D0001`–`D3000`), `9` closed restaurants, `430` zero-spice dishes, `0` orphan FKs, `0` mismatches
- Express 4 API (`apps/api`) with `GET /health`, Better Auth 1.7.32 email/password sessions (`/api/auth/*`), `POST /api/eval/token`, `GET/PATCH /api/profile`, unified `requireAuth`, Commerce Catalogue API, Cart/Confirmation/Checkout/Order Lifecycle API
- Authenticated remote **MCP server at `/mcp`** using `@modelcontextprotocol/sdk@1.32.3` (stateless Streamable HTTP, bearer-only auth, exact 8 mandated tools with strict input/output schemas and annotations) — see [docs/MCP_CONTRACT.md](./docs/MCP_CONTRACT.md) and [docs/MCP_SETUP.md](./docs/MCP_SETUP.md)
- Minimal Next.js 15 App Router + Tailwind CSS v4 development placeholder (`apps/web`)
- ESLint 9, Prettier, TypeScript strict mode, offline Vitest suite, isolated Neon branch live integration tests, and `pnpm mcp:smoke`

> **Not yet implemented:** Gemini agent orchestration, SSE chat streaming, final frontend UI, Playwright E2E tests, full 40-intent evaluation harness, and deployment.

## Prerequisites

- Node.js `>= 22.0.0` (verified on `v22.16.0`)
- pnpm `10.34.10` (`corepack enable` or global pnpm)
- Git `>= 2.x`
- Neon PostgreSQL database (configured via `DATABASE_URL` pooled & `DIRECT_URL` unpooled in local `.env`)

## Fresh Setup & Database Installation

1. Install dependencies and prepare local env:

```powershell
pnpm install
Copy-Item .env.example .env
# Edit .env locally and set DATABASE_URL (pooled) and DIRECT_URL (direct/unpooled)
```

2. Place the official dataset files under `data/raw/` (gitignored; never commit them):
   - `data/raw/restaurants.json`
   - `data/raw/dishes.json`
   - `data/raw/intents.json` (kept for Phase 5 evaluation; not ingested into commerce tables)

3. Verify connectivity, migrate, seed, and verify catalogue:

```powershell
pnpm db:check
pnpm db:migrate
pnpm db:seed
pnpm db:verify
```

_(Ordinary `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` require no live database credentials.)_

## Developer Scripts

| Command                 | Description                                                          |
| ----------------------- | -------------------------------------------------------------------- |
| `pnpm dev`              | Build shared/db packages, then start web (`:3000`) and api (`:4000`) |
| `pnpm dev:web`          | Build `@twiggy/shared`, then start Next.js dev server on `:3000`     |
| `pnpm dev:api`          | Build internal packages, then start Express dev server on `:4000`    |
| `pnpm build`            | Build all workspace packages in topological order                    |
| `pnpm lint`             | Run ESLint across the workspace                                      |
| `pnpm typecheck`        | Build internal packages, then typecheck all workspace packages       |
| `pnpm test`             | Run offline Vitest unit and HTTP tests                               |
| `pnpm test:integration` | Run live DB + MCP SDK tests (requires isolated `TEST_DATABASE_URL`)  |
| `pnpm mcp:smoke`        | Run end-to-end MCP smoke script against isolated `TEST_DATABASE_URL` |
| `pnpm format`           | Format files with Prettier                                           |
| `pnpm format:check`     | Verify Prettier formatting                                           |
| `pnpm db:check`         | Read-only connectivity & preflight schema check                      |
| `pnpm db:generate`      | Generate reviewed SQL migration files via Drizzle Kit                |
| `pnpm db:migrate`       | Apply SQL migrations via `DIRECT_URL`                                |
| `pnpm db:seed`          | Validate & transactionally upsert `data/raw/*.json` (idempotent)     |
| `pnpm db:verify`        | Full SHA-256 normalized comparison of Neon DB vs `data/raw/*.json`   |
| `pnpm db:studio`        | Open Drizzle Studio locally                                          |

## Repository Structure

```text
twiggy-genie/
├── apps/
│   ├── api/            # @twiggy/api — Express 4 backend (REST, future auth, /mcp, SSE)
│   └── web/            # @twiggy/web — Next.js App Router frontend
├── packages/
│   ├── db/             # @twiggy/db — Neon PostgreSQL, Drizzle schema, migrations, seed/verify
│   └── shared/         # @twiggy/shared — Domain constants & Zod schemas
├── data/raw/           # Gitignored official hackathon dataset (untouched)
├── docs/               # Walkthrough preparation and technical notes
├── evals/              # Planned reproducible evaluation harness (Phase 5)
├── tests/              # Planned Playwright E2E tests (Phase 5)
├── AGENTS.md           # Persistent contributor / AI agent instructions
├── PROJECT_CONTEXT.md  # Requirements, verified dataset findings, status
├── ARCHITECTURE.md     # Implemented ER diagram & planned system architecture
├── DECISIONS.md        # Architecture decision records (ADRs)
├── BUILD_LOG.md        # Genuine chronological build & verification log
└── AI_USAGE.md         # AI assistance disclosure
```

## Developer Experience — PowerShell Auth Examples (Placeholders Only)

```powershell
# 1. Start API & Web (requires .env with DATABASE_URL, DIRECT_URL, BETTER_AUTH_SECRET)
pnpm dev

# 2. Sign up a normal user
Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/auth/sign-up/email" `
  -Headers @{ Origin = "http://localhost:3000" } -ContentType "application/json" `
  -SessionVariable webSession `
  -Body '{"name":"Demo User","email":"demo@example.com","password":"ReplaceWithStrongPassword1!"}'

# 3. Log in with session cookie
Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/auth/sign-in/email" `
  -Headers @{ Origin = "http://localhost:3000" } -ContentType "application/json" `
  -SessionVariable webSession `
  -Body '{"email":"demo@example.com","password":"ReplaceWithStrongPassword1!"}'

# 4. Retrieve authenticated profile (initially isComplete: false)
Invoke-RestMethod -Method Get -Uri "http://localhost:4000/api/profile" -WebSession $webSession

# 5. Complete / update dietary preferences
Invoke-RestMethod -Method Patch -Uri "http://localhost:4000/api/profile" `
  -WebSession $webSession -ContentType "application/json" `
  -Body '{"city":"Bengaluru","diet":"veg","defaultBudgetInr":500,"allergens":["peanuts"]}'

# 6. Create two evaluator tokens (public endpoint, no API key)
$t1 = (Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
$t2 = (Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token

# 7-8. Access evaluator profiles & verify distinct isolated userIds
$p1 = Invoke-RestMethod -Method Get -Uri "http://localhost:4000/api/profile" -Headers @{ Authorization = "Bearer $t1" }
$p2 = Invoke-RestMethod -Method Get -Uri "http://localhost:4000/api/profile" -Headers @{ Authorization = "Bearer $t2" }
$p1.profile.userId -ne $p2.profile.userId

# 9. Log out normal user session
Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/auth/sign-out" `
  -Headers @{ Origin = "http://localhost:3000" } -WebSession $webSession
```

## Phase 2B Commerce Catalogue API (Authenticated)

- `GET /api/restaurants` — Same-dish constrained restaurant search with deterministic ranking & ETA
- `GET /api/restaurants/:restaurantId` — Restaurant detail (explicit `CLOSED` status when unavailable, no raw `description`)
- `GET /api/restaurants/:restaurantId/menu` — Guardrail-filtered menu preserving `spice_level = 0`
- `GET /api/dishes/search` — Dish-level search with budget, spice, ETA, diet, and allergen enforcement

## Phase 2C Cart, Checkout & Order Lifecycle API (Authenticated)

- `GET /api/cart`, `POST /api/cart/items` (`add`/`set`/atomic replace), `PATCH /api/cart/items/:dishId`, `DELETE /api/cart/items/:dishId`, `DELETE /api/cart`
- `POST /api/orders/preview` — Revalidates cart, issues round-1 confirmation (`5 min` TTL) bound to `user_id`, `cart_version`, and canonical snapshot digest
- `POST /api/orders` — Transactional checkout (returns `409 ADDITIONAL_CONFIRMATION_REQUIRED` round-2 challenge for `>INR 2,000` or `>defaultBudget`; no bypass boolean)
- `GET /api/orders`, `GET /api/orders/:orderId`, `GET /api/orders/:orderId/track`, `POST /api/orders/:orderId/cancel` (permitted in `PLACED`/`ACCEPTED` only)

## Feature Status Checklist

- [x] Phase 0 — Repository & dataset audit
- [x] Phase 1A — Workspace, tooling, shared schemas, API/Web shells, docs
- [x] Phase 1B — Neon PostgreSQL, Drizzle schema, migrations, idempotent seeding & verification
- [x] Phase 2A — Better Auth, `POST /api/eval/token`, profile API, user isolation & tests
- [x] Phase 2B — Commerce Catalogue API, deterministic search, Haversine ETA & M5 guardrails
- [x] Phase 2C — Cart mutations, two-round confirmations, checkout & order lifecycle simulator
- [x] Phase 3 — Authenticated Streamable HTTP MCP server (`/mcp`, 8 exact tools)
- [ ] Phase 4 — Genie chat UI, Gemini via Vercel AI SDK, SSE tool traces
- [ ] Phase 5 — Reproducible evals (target: all 40 intents) & Playwright E2E
- [ ] Phase 6 — Polish, bonus targets, deployment

## Official Contract (Implemented)

- `POST /api/eval/token` → creates an isolated user and returns `{ "token": "..." }`
- Remote MCP endpoint: `/mcp` (stateless Streamable HTTP, per-user bearer auth only)
- Exact tool names: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`
- Full schemas & setup: [docs/MCP_CONTRACT.md](./docs/MCP_CONTRACT.md) · [docs/MCP_SETUP.md](./docs/MCP_SETUP.md)

## Known Limitations

- Raw dataset (`data/raw/`) is intentionally gitignored and must be present locally to run `pnpm db:seed` / `pnpm db:verify`.
- Known peer dependency warning: `better-call@1.4.6` declares `zod@^4.0.0` while the workspace pins `zod@3.25.76`. Passing the 2 Phase 2A integration tests does not prove every compatibility edge case is resolved.
- Verified Phase 0 dataset caveats preserved in DB: `430` dishes have `spice_level: 0` (README states `1–5`), `93` `Fish Fry` dishes lack a `fish` allergen tag, `8` restaurant descriptions contain prompt injections (preserved verbatim by hash), `"Spice House 7"` does not exist, and Pune has no `Paneer Biryani`. See [PROJECT_CONTEXT.md](./PROJECT_CONTEXT.md).

## AI Usage Summary

AI tools assisted with requirements review (ChatGPT) and Phase 0/1A/1B/2A/2B audit, implementation, and verification (Antigravity). See [AI_USAGE.md](./AI_USAGE.md) for full details.
