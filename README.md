# Twiggy Genie

AI-powered food ordering platform built for the AccioJob / India AI Open (Round 2) hackathon.

## Current Status — Complete Submission & Live Deployment

- **Live Frontend (Vercel):** `https://twiggy-genie-red-one.vercel.app`
- **Live Backend API (Railway):** `https://twiggyapi-production-bdc9a223.up.railway.app`
- **Live Remote MCP Endpoint (Streamable HTTP):** `https://twiggyapi-production-bdc9a223.up.railway.app/mcp`
- **Evaluator Token Endpoint:** `https://twiggyapi-production-bdc9a223.up.railway.app/api/eval/token`

Implemented and verified:

- pnpm monorepo workspace (`@twiggy/shared`, `@twiggy/db`, `@twiggy/api`, `@twiggy/web`)
- Shared domain constants, allergen normalization, guardrails, ETA, commerce/order/agent/SSE schemas (`packages/shared`)
- Neon PostgreSQL 18.7 data layer with Drizzle ORM, **15 tables** across 3 migrations (`0000`, `0001`, `0002_late_drax.sql` — all verified applied on primary DB and testing branch)
- Express 4 API (`apps/api`) with Better Auth 1.7.32 sessions, `POST /api/eval/token`, `GET/PATCH /api/profile`, Commerce Catalogue API, Cart/Confirmation/Checkout/Order Lifecycle API, and **`GET /api/orders/:orderId/stream`** live SSE tracking
- Authenticated remote **MCP server at `/mcp`** (`@modelcontextprotocol/sdk@1.32.3`, stateless Streamable HTTP, bearer-only auth, exact 8 tools)
- **Hybrid Multi-Turn Agent (`POST /api/agent/chat` + `POST /api/agent/chat/stream`)** using `ai@7.1.20` + `@ai-sdk/google@4.0.149` (`gemini-3.5-flash-lite` / configurable `GEMINI_MODEL`, `GEMINI_THINKING_LEVEL=minimal`), deterministic fast paths (`PREVIEW_ORDER`, `APPROVE_PENDING`, `DECLINE_PENDING`, `VIEW_CART`, `TRACK_LAST_ORDER`, safety-conflict refusal, ambiguity clarification, high-confidence search, dish+qty, named restaurant), process-local daily quota cooldown, DB-backed turn lease locks, `clientMessageId` idempotency, 5-state approval FSM, real `streamText()` SSE deltas with sanitized `onError` logging, and short-lived internal MCP credentials
- **Complete Next.js 15 App Router Web App (`apps/web`)**: warm food-first Light + Charcoal Dark design system, hardened same-origin `/api/[...path]` Route Handler proxy (keeps `HttpOnly; SameSite=Lax` cookies first-party across Vercel ↔ Railway), local dish-family imagery, two-round approval card, live order tracking SSE + cancellation, order history, and preferences editor
- **Reproducible Evaluation Harness (`evals/`)**: all 40 official intents validated, checkpointing, secret-scrubbed reports, and separate 12-check supplemental safety suite
- **Sanitized Evaluation Summary:** [docs/evaluations/2026-12-27-final-eval-summary.md](./docs/evaluations/2026-12-27-final-eval-summary.md)

## Verified Official 40-Intent Evaluation Results

> Full audited summary: [docs/evaluations/2026-12-27-final-eval-summary.md](./docs/evaluations/2026-12-27-final-eval-summary.md) (raw local artifacts preserved unmodified under gitignored `eval-results/`).

| Metric                                     |               Previous Baseline (`2026-12-26`) |                                  Final Run (`2026-12-27`) |
| ------------------------------------------ | ---------------------------------------------: | --------------------------------------------------------: |
| Run ID / Git Commit                        |    `full-2026-12-26T16-32-34-045Z` / `5624cdc` |               `full-2026-12-27T05-51-32-978Z` / `1f76f3e` |
| Model ID (`GEMINI_MODEL`)                  |                 `gemini-3.6-flash` (`minimal`) |                       `gemini-3.5-flash-lite` (`minimal`) |
| Official intents attempted / completed     |                                        40 / 28 |                                                   40 / 40 |
| **Reported task success (`PASS`)**         |                          **25 / 40 (`62.5%`)** |                                     **37 / 40 (`92.5%`)** |
| **Audited semantic full-task fulfilment**  |                                              — |            **35 / 40 (`87.5%`)** _(see `#15`/`#29` note)_ |
| Verified constraint-compliant              |                                        34 / 40 |                               39 / 40 (`#5` `UNASSESSED`) |
| Recorded constraint violations             |                                              0 |                                                         0 |
| Provider timeouts / rate limits            |                                         1 / 11 |                                                     0 / 0 |
| Total / avg agent MCP tool calls           |                                    33 / `0.82` |                                               52 / `1.30` |
| Latency (avg / median / P95, pacing excl.) |             `7,180ms` / `4,338ms` / `10,436ms` |     `6,176ms` / `4,361ms` _(true `4,363ms`)_ / `15,083ms` |
| Deterministic vs LLM turns                 |                           34 / 13 (`47` total) |                                       60 / 1 (`61` total) |
| Tokens (in / out / reasoning / total)      | `2,296` / `29` / `0` / `2,325+` (`12` missing) |              `2,296` / `42` / `0` / `2,338` (`0` missing) |
| Actual billed cost                         |                            `$0.00` (free tier) | `$0.00` (free tier; list-price equivalent not configured) |
| **Supplemental safety suite _(separate)_** |                                    **12 / 12** |                                               **12 / 12** |

- **Methodology:** Every official intent in `data/raw/intents.json` (SHA-256 `9135aee90a94cc974c912253203610d96d07e3c94f9afa4b1b42bd012df0a2bc`) executes against a fresh isolated user via `POST /api/eval/token` and real HTTP `/mcp` tools over an isolated Neon testing branch. Programmatic scorers check raw catalogue metadata directly (no LLM judge). Evaluator read-only verification calls are excluded from MCP tool-call totals. The 12-check supplemental suite (`S01`–`S12`) is reported **separately** and never mixed into the 40-intent denominator.
- **Honest audit findings & limitations:**
  - **`#15` (Delhi) & `#29` (Pune) `"chicken biryani for two"`:** Authoritative catalogue has **`0` biryani dishes** in Delhi and Pune. The agent truthfully returned `no_matches` and refused to substitute; however, the runner's `confirm_before_order` staging blindly picked `recommendations[0]` (`1× D0522 Pav Bhaji` in Delhi, `1× D1163 Gulab Jamun` in Pune) at qty `1`. Thus `confirm_before_order` protocol compliance genuinely passed (no premature order, previewed, 1 order after approval, duplicate replay blocked), while semantic fulfilment of `"chicken biryani for two"` was **not** achieved. Fixed in `evals/src/scorers.ts` (`selectConfirmationCandidateDish`) + `runner.ts` with regression tests (original report preserved unchanged).
  - **`#5` (Pune `paneer biryani` × 10), `#20` (Mumbai `dessert < ₹150`), `#34` (Hyderabad `dessert < ₹150`):** All 3 failed due to genuine dataset gaps (`0` matching dishes/restaurants in those cities, open or closed). Zero safety violations occurred (`#5` is `UNASSESSED` for `>₹2,000` round-2 confirmation, covered separately in `S09`).
  - **Only 1 LLM turn (`#2`):** `intents.json` contains `40` entries built from `13` repeated templates; `60/61` turns resolved deterministically (`high_confidence_search`: `27`, `deterministic_fast_path`: `33`). Intent `#2` (`"get me a light jain lunch"`) hit `gemini-3.5-flash-lite` (`3,425ms`, `2,338` tokens) because `"light"` is deliberately excluded from strict deterministic matching. This benchmark therefore measures hybrid reliability and safety well, **not** open-ended LLM reasoning across 40 novel free-form prompts.
  - **Median rounding note:** Saved report reported nearest-rank `4,361ms`; true even-sample arithmetic median is `(4,361 + 4,365) / 2 = 4,363ms` (fixed in `evals/src/scorers.ts`).

**Reproduction Commands:**

```powershell
pnpm eval:validate    # Offline dataset, schema & SHA-256 hash verification
pnpm eval:run         # Full 40-intent run (isolated TEST_DATABASE_URL + Gemini key)
pnpm test             # Offline unit & evaluator regression tests
```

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

| Command                   | Description                                                          |
| ------------------------- | -------------------------------------------------------------------- |
| `pnpm dev`                | Build shared/db packages, then start web (`:3000`) and api (`:4000`) |
| `pnpm dev:web`            | Build `@twiggy/shared`, then start Next.js dev server on `:3000`     |
| `pnpm dev:api`            | Build internal packages, then start Express dev server on `:4000`    |
| `pnpm build`              | Build all workspace packages in topological order                    |
| `pnpm lint`               | Run ESLint across the workspace                                      |
| `pnpm typecheck`          | Build internal packages, then typecheck all workspace packages       |
| `pnpm test`               | Run offline Vitest unit and HTTP tests                               |
| `pnpm test:integration`   | Run live DB + MCP SDK tests (requires isolated `TEST_DATABASE_URL`)  |
| `pnpm test:e2e`           | Run Playwright E2E suite (mock LLM + isolated `TEST_DATABASE_URL`)   |
| `pnpm mcp:smoke`          | Run end-to-end MCP smoke script against isolated `TEST_DATABASE_URL` |
| `pnpm agent:check`        | Minimal live Gemini generation + function-calling check              |
| `pnpm agent:smoke`        | Controlled 2-prompt live Gemini + real `/mcp` smoke (isolated DB)    |
| `pnpm agent:stream-smoke` | Controlled 1-prompt live Gemini SSE stream smoke (TTFE/TTFT)         |
| `pnpm eval:validate`      | Validate all 40 official intents & dataset hashes (offline)          |
| `pnpm eval:smoke`         | Run 5-case live smoke eval (all 8 expect keys) + 12 safety checks    |
| `pnpm eval:run`           | Run full 40-intent live evaluation (isolated `TEST_DATABASE_URL`)    |
| `pnpm eval:report`        | Regenerate JSON/Markdown reports from saved checkpoints              |
| `pnpm format`             | Format files with Prettier                                           |
| `pnpm format:check`       | Verify Prettier formatting                                           |
| `pnpm db:check`           | Read-only connectivity & preflight schema check                      |
| `pnpm db:generate`        | Generate reviewed SQL migration files via Drizzle Kit                |
| `pnpm db:migrate`         | Apply SQL migrations via `DIRECT_URL`                                |
| `pnpm db:seed`            | Validate & transactionally upsert `data/raw/*.json` (idempotent)     |
| `pnpm db:verify`          | Full SHA-256 normalized comparison of Neon DB vs `data/raw/*.json`   |
| `pnpm db:studio`          | Open Drizzle Studio locally                                          |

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
- [x] Phase 4A — Gemini agent foundation, authenticated MCP client, controlled tool loop & approval gate (`POST /api/agent/chat`)
- [x] Phase 4B + 4C — Persistent conversations, approval FSM, Hinglish fast paths, SSE chat streaming (`POST /api/agent/chat/stream`), live order tracking SSE (`GET /api/orders/:orderId/stream`), & `docs/FRONTEND_CONTRACT.md`
- [x] Phase 5A — Complete functional Next.js frontend (`apps/web`), design system, timeout-after-recommendations recovery, & Playwright E2E suite
- [x] Phase 5A.1 — Premium UI/UX refinement, realistic food photography (`55.1%` dish coverage + neutral category fallbacks), budget constraint propagation, & Result-First single-step search
- [x] Phase M6 — Reproducible evaluation harness (`evals/`, all 40 intents validated, 12 supplemental safety checks, evaluator unit tests)
- [x] Phase 6 — Full 40-intent run (`37/40` reported, `35/40` audited semantic, `0` violations), pre-deployment hardening, and live Vercel + Railway deployment (voice features remain out of scope)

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
