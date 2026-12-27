# Twiggy Genie

AI-powered food ordering platform built for the **AccioJob / India AI Open (Round 2)** hackathon. Twiggy Genie combines a deterministic commerce backend, an authenticated stateless **Streamable HTTP MCP server**, and a **hybrid deterministic + Gemini conversational agent** inside a single modular monolith, backed by a polished Next.js 15 web application.

## Live Links

| Surface                                   | URL                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------- |
| **Live Web App (Vercel)**                 | https://twiggy-genie-red-one.vercel.app                             |
| **Backend API (Railway)**                 | https://twiggyapi-production-bdc9a223.up.railway.app                |
| **Remote MCP Endpoint (Streamable HTTP)** | https://twiggyapi-production-bdc9a223.up.railway.app/mcp            |
| **Evaluator Token Endpoint**              | https://twiggyapi-production-bdc9a223.up.railway.app/api/eval/token |
| **Health Check**                          | https://twiggyapi-production-bdc9a223.up.railway.app/health         |
| **Public Repository**                     | https://github.com/sameervarshney03/twiggy-genie                    |

---
## Demo Login for Judges

Live App: https://twiggy-genie-red-one.vercel.app/

| Field | Value |
|-------|-------|
| Email | demo@user.in |
| Password | demouser |

Alternatively, judges can create a fresh account to test
personalized dietary preferences, allergies and cart isolation.

All orders are simulated. No real payments are processed.


## Quick Demo for Judges

> **Demo access:** Judges can use the demo credentials above
> for immediate access or create a fresh account to test
> personalized preferences and cart isolation. External MCP
> clients can obtain an isolated evaluator bearer token via
> `POST /api/eval/token`.

### Option A — Live Web App (`https://twiggy-genie-red-one.vercel.app`)

1. Open **[https://twiggy-genie-red-one.vercel.app](https://twiggy-genie-red-one.vercel.app)** and click **Create account**.
2. Register with any email and password (`>= 8` chars; `@eval.twiggy-genie.invalid` is reserved and blocked for normal signups).
3. Complete the onboarding screen using an example profile (e.g., **City:** `Bengaluru`, **Diet:** `veg`, **Allergens:** `peanut`, **Default Budget:** `500`).
4. Try these **three recommended natural-language prompts**:

| #     | Prompt                                                                                                          | Expected Behavior                                                                                                                                                                                                                                          |
| ----- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | `order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian`                       | Returns verified veg, peanut-free, spice `>= 3`, `< ₹300`, `<= 30 min` dishes in Bengaluru via `search_restaurants` (`0` premature orders). Click **Add** → say `Please preview my order.` → reply `yes, confirm` to place 1 order with live tracking SSE. |
| **2** | `I want prawn curry` _(with `shellfish` allergen)_ **or** `get me a light jain lunch` _(with `jain` in Mumbai)_ | Either refuses the conflicting allergen item truthfully and suggests safe alternatives, or routes the subjective `"light"` modifier through `gemini-3.5-flash-lite` to return verified Jain Healthy options (`D0933`, etc.).                               |
| **3** | `something nice`                                                                                                | Asks **exactly one** relevant clarifying question (cuisine, spice level, or budget) instead of guessing or placing an order.                                                                                                                               |

### Option B — Direct Remote MCP Inspector

1. Mint a fresh isolated evaluator token (example profile):

```bash
curl -X POST https://twiggyapi-production-bdc9a223.up.railway.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

_(Windows PowerShell equivalent:)_

```powershell
$token = (Invoke-RestMethod -Method Post `
  -Uri "https://twiggyapi-production-bdc9a223.up.railway.app/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
```

2. Run `npx @modelcontextprotocol/inspector`.
3. Select **Transport Type:** `Streamable HTTP`.
4. Enter **URL:** `https://twiggyapi-production-bdc9a223.up.railway.app/mcp`.
5. Add header: `Authorization: Bearer <token-from-step-1>`.
6. Click **Connect** → **List Tools** — returns all **8 exact tools** (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).

---

## Architecture

```mermaid
flowchart LR
  User["Browser User"] --> Web["apps/web (Next.js 15 on Vercel)"]
  Web -->|"/api/* same-origin proxy"| API["apps/api (Express 4 on Railway, 1 replica)"]
  Eval["Evaluator / MCP Inspector"] -->|"POST /api/eval/token"| API
  Eval -->|"POST /mcp (Bearer token)"| MCP["/mcp (Streamable HTTP, 8 tools)"]
  subgraph Backend ["apps/api — Modular Monolith"]
    Auth["Better Auth + Hashed Opaque Eval Tokens"]
    Agent["Hybrid Agent (Deterministic Fast Paths + Gemini)"]
    MCP
    Commerce["Commerce Services + M5 Guardrails + Lifecycle Sim"]
  end
  API --> Auth
  API --> Agent
  API --> Commerce
  Agent -->|"Internal short-lived Bearer"| MCP
  MCP --> Commerce
  Auth --> DB[("Neon PostgreSQL (packages/db / Drizzle ORM)")]
  Commerce --> DB
```

- **Shared safety path:** Both external MCP clients and the Genie web agent execute all commerce actions through the **same** authenticated `POST /mcp` server and deterministic server-side guardrails.
- **Same-origin auth proxy:** `apps/web/src/app/api/[...path]/route.ts` keeps `HttpOnly; SameSite=Lax` cookies first-party across `vercel.app` ↔ `up.railway.app` while preserving CSRF `Origin` checks and unbuffered SSE streaming (and blocking `/api/mcp` so external MCP traffic hits Railway directly).

---

## Tech Stack

- **Monorepo:** `pnpm` workspaces (`@twiggy/shared`, `@twiggy/db`, `@twiggy/api`, `@twiggy/web`), TypeScript strict mode
- **Frontend:** Next.js 15 App Router, React 19, Tailwind CSS v4, `lucide-react`, `motion/react`
- **Backend:** Express 4, Zod, Helmet, CORS, Pino (secret-redacting structured logger), Server-Sent Events (SSE)
- **Database:** PostgreSQL hosted on Neon (15 tables, 3 SQL migrations), Drizzle ORM, `pg` Pool
- **Authentication:** Better Auth `1.7.32` (email/password sessions) + SHA-256 hashed 32-byte CSPRNG opaque evaluator tokens
- **MCP Server:** Official `@modelcontextprotocol/sdk@1.32.3` (stateless Streamable HTTP)
- **AI Agent:** Vercel AI SDK (`ai@7.1.20`) + `@ai-sdk/google@4.0.149` (evaluated with `gemini-3.5-flash-lite`, `GEMINI_THINKING_LEVEL=minimal`)
- **Testing & Evals:** Vitest (208 offline + 18 live DB/MCP integration tests), Playwright (2 E2E flows), custom deterministic evaluation harness (`evals/`)

---

## Feature Status Matrix

### Mandatory Requirements (`M1`–`M6`)

| ID     | Requirement                                                              | Status      | Implementation Highlights                                                                                                                                                                                                                        |
| ------ | ------------------------------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **M1** | Auth, user profiles & per-user isolation                                 | ✅ Complete | Better Auth email/password sessions, `POST /api/eval/token` isolated user creation, `GET/PATCH /api/profile`, unified `requireAuth`, reserved eval domain block                                                                                  |
| **M2** | Commerce API, filters, ETA, cart, closed blocking & lifecycle            | ✅ Complete | Same-dish matching, Haversine ETA (`20 km/h`, city-centroid fallback), closed-restaurant blocking (`R013`), single-restaurant cart, atomic replace, simulated lifecycle (`PLACED→ACCEPTED→PREPARING→OUT_FOR_DELIVERY→DELIVERED`) & cancel cutoff |
| **M3** | Authenticated remote MCP server (`/mcp`)                                 | ✅ Complete | `@modelcontextprotocol/sdk@1.32.3` stateless Streamable HTTP, bearer-only auth (no cookie fallback), exact 8 tools, strict `.strict()` schemas, expiring user-bound `confirmation_id`                                                            |
| **M4** | Natural language agent (multi-turn, edits, clarification, approval)      | ✅ Complete | DB-backed persistent conversations + turn leases, hybrid deterministic + Gemini routing, quantity-pronoun edits, clarification before action, explicit approval gate, `PREVIEW_ORDER` & post-checkout duplicate guard                            |
| **M5** | Deterministic guardrails (diet, allergens, budget, `>₹2,000`, injection) | ✅ Complete | Non-weakening diet intersection, allergen union + dish-name conflict checks (`Fish Fry`, `Prawn`, etc.), strict vs inclusive budgets, two-round `>₹2,000` confirmation, raw `description` omitted from DTOs                                      |
| **M6** | Reproducible evaluations (`≥25` intents; target `40`)                    | ✅ Complete | All `40/40` official intents executed reproducibly against isolated Neon testing branch: **`35/40 (87.5%)`** task success, **`39/40`** verified compliant, **`0`** violations, **`12/12`** supplemental safety checks                            |

### Good-to-Have (`G1`–`G3`) & Bonus Targets

| Item                                        | Status                               | Notes                                                                                                                                              |
| ------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **G1** Streaming responses with tool traces | ✅ Complete                          | Real `streamText()` SSE (`POST /api/agent/chat/stream`), monotonic `seq`, `15s` heartbeats, expandable UI tool traces, sanitized `onError` logging |
| **G2** Preference memory                    | ✅ Complete                          | Persistent profile preferences + conversation-scoped `active_context_json` search constraints                                                      |
| **G3** Live order tracking                  | ✅ Complete                          | Authenticated `GET /api/orders/:orderId/stream` SSE + UI timeline & cancellation                                                                   |
| **Bonus: Hinglish support**                 | ✅ Complete                          | Roman-script Hinglish discovery, clarifications, previews, and approvals (`haan confirm kar de`, `kuch healthy aur chatpata`, `mera order dikhao`) |
| **Bonus: Voice ordering**                   | ⏳ Not implemented                   | Out of scope for submission deadline                                                                                                               |
| **Bonus: Time-aware suggestions**           | ⏳ Partial (contextual parsing only) | Meal-occasion words (`breakfast`, `lunch`, `dinner`, `evening snack`) parsed as contextual modifiers; no clock-driven auto-ranking                 |

---

## Verified Official 40-Intent Evaluation Results

> Full sanitized evidence: [docs/evaluations/2026-12-27-final-eval-summary.md](./docs/evaluations/2026-12-27-final-eval-summary.md) (raw artifacts remain gitignored under `eval-results/` and unmodified).

### Primary Corrected Benchmark vs Historical Runs

| Metric                                     |                                 Baseline (`2026-12-26`) |                          Pre-Fix Audit (`2026-12-27`) |             **Primary Corrected (`2026-12-27`)** |
| ------------------------------------------ | ------------------------------------------------------: | ----------------------------------------------------: | -----------------------------------------------: |
| Run ID / Git Commit                        |             `full-2026-12-26T16-32-34-045Z` / `5624cdc` |           `full-2026-12-27T05-51-32-978Z` / `1f76f3e` |  **`full-2026-12-27T06-09-31-911Z` / `f927323`** |
| Model ID (`GEMINI_MODEL`)                  |                          `gemini-3.6-flash` (`minimal`) |                   `gemini-3.5-flash-lite` (`minimal`) |          **`gemini-3.5-flash-lite` (`minimal`)** |
| Attempted / Completed                      |                                               `40 / 28` |                                             `40 / 40` |                                    **`40 / 40`** |
| **Task success (`PASS`)**                  |                                     `25 / 40` (`62.5%`) |                                 `37 / 40` (`92.5%`)\* |                          **`35 / 40` (`87.5%`)** |
| **Verified constraint-compliant**          |                                               `34 / 40` |                                             `39 / 40` |                **`39 / 40`** (`#5` `UNASSESSED`) |
| **Recorded constraint violations**         |                                                     `0` |                                                   `0` |                                          **`0`** |
| Provider timeouts / rate limits            |                                                `1 / 11` |                                               `0 / 0` |                                      **`0 / 0`** |
| Total / avg agent MCP tool calls           |                                             `33 / 0.82` |                                           `52 / 1.30` |              **`49 / 1.225`** _(rounded `1.23`)_ |
| Avg / median / P95 latency                 | `7,180ms` / `4,338ms` _(true `4,396.5ms`)_ / `10,436ms` | `6,176ms` / `4,361ms` _(true `4,363ms`)_ / `15,083ms` |     **`6,252.425ms` / `4,664.5ms` / `17,315ms`** |
| Deterministic vs LLM turns                 |                                  `34 / 13` (`47` total) |                                 `60 / 1` (`61` total) |                        **`55 / 1` (`56` total)** |
| Tokens (in / out / reas / total)           |                `2,296 / 29 / 0 / 2,325+` (`12` missing) |                `2,296 / 42 / 0 / 2,338` (`0` missing) |       **`2,296 / 22 / 0 / 2,318` (`0` missing)** |
| Actual billed cost                         |                                     `$0.00` (free tier) |                                   `$0.00` (free tier) | **`$0.00`** (free tier; list-price unconfigured) |
| **Supplemental safety suite _(separate)_** |                                               `12 / 12` |                                             `12 / 12` |                                    **`12 / 12`** |

_\*Why `37/40` became `35/40`:_ During the integrity audit of `1f76f3e`, we discovered that the simulated user in `evals/src/runner.ts` blindly staged `recommendations[0]` after truthful `no_matches` responses for `#15` (Delhi) and `#29` (Pune) `"chicken biryani for two"` (where `0` biryani dishes exist). Extracting `selectConfirmationCandidateDish()` in `evals/src/scorers.ts` stopped unrelated fallback staging and fixed even-sample median rounding (historical baselines: `4,338ms` nearest-rank → `4,396.5ms` true median on `25/40`; `4,361ms` nearest-rank → `4,363ms` true median on `37/40`), yielding the honest **`35/40 (87.5%)`** benchmark where **all 5 failures are genuine catalogue gaps** (`#5`, `#15`, `#29` missing biryani in Pune/Delhi; `#20`, `#34` missing Desserts/cheap veg tree-nut-free items in Mumbai/Hyderabad).

- **Methodology:** Each of the 40 official intents (`data/raw/intents.json`, SHA-256 `9135aee90a94cc974c912253203610d96d07e3c94f9afa4b1b42bd012df0a2bc`) runs in isolation via `POST /api/eval/token` + real HTTP `/mcp` tools against an isolated Neon testing branch. Programmatic scorers check raw catalogue metadata directly (no LLM judge). Evaluator verification reads are excluded from tool-call totals. The 12-check supplemental suite (`S01`–`S12`) is kept strictly separate from the 40-intent denominator.
- **Why only 1 LLM turn (`#2`):** `intents.json` contains `40` entries built from `13` repeated templates. `55/56` turns resolved deterministically (`27` `high_confidence_search`, `28` `deterministic_fast_path`); only `#2` (`"get me a light jain lunch"`) used `gemini-3.5-flash-lite` (`3,572ms`, `2,318` tokens) because `"light"` is deliberately excluded from strict deterministic matching.

---

## Immutable Official Contract & MCP Tools

### 1. Create Isolated Evaluator Token (`POST /api/eval/token`)

Public endpoint (rate-limited, returns `{ "token": "..." }` only, `Cache-Control: no-store`):

```bash
curl -X POST https://twiggyapi-production-bdc9a223.up.railway.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

### 2. Connect with MCP Inspector

1. Run `npx @modelcontextprotocol/inspector`.
2. Select Transport Type: **`Streamable HTTP`**.
3. URL: **`https://twiggyapi-production-bdc9a223.up.railway.app/mcp`**.
4. Authentication header: `Authorization: Bearer <token-from-eval-token>`.
5. Click **Connect** → **List Tools** (returns the exact 8 tools below).

### 3. Exact 8 MCP Tools & Example Inputs

| #   | Tool Name            | Example Input                                                               | Purpose                                                            |
| --- | -------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1   | `search_restaurants` | `{"cuisine":"South Indian","maxPrice":299,"minSpice":3,"maxEtaMinutes":30}` | Same-dish filtered search in user's city (omits raw `description`) |
| 2   | `get_menu`           | `{"restaurant_id":"R085","maxPrice":299}`                                   | Guardrail-filtered menu preserving `spice_level = 0`               |
| 3   | `add_to_cart`        | `{"dish_id":"D2114","quantity":1,"mode":"add"}`                             | `add`/`set`/`replace`/`remove`/`clear` single-restaurant cart      |
| 4   | `view_cart`          | `{}`                                                                        | Authoritative cart, prices, ETA, version & active constraints      |
| 5   | `preview_order`      | `{}`                                                                        | Revalidates cart & mints expiring round-1 `confirmation_id`        |
| 6   | `place_order`        | `{"confirmation_id":"<uuid>"}`                                              | Transactional checkout (`>₹2,000` returns round-2 challenge)       |
| 7   | `track_order`        | `{"order_id":"<uuid>"}`                                                     | Simulated lifecycle status & ETA                                   |
| 8   | `cancel_order`       | `{"order_id":"<uuid>"}`                                                     | Cancel during `PLACED`/`ACCEPTED` only                             |

Full schemas and error codes: [docs/MCP_CONTRACT.md](./docs/MCP_CONTRACT.md) · [docs/MCP_SETUP.md](./docs/MCP_SETUP.md).

---

## Local Setup (Windows PowerShell & Linux)

### Prerequisites

- Node.js `>= 22.0.0` (verified on `v22.16.0`)
- `pnpm` `10.34.10` (`corepack enable`)
- Neon PostgreSQL database (`DATABASE_URL` pooled + `DIRECT_URL` direct/unpooled)
- Gemini API key (`GOOGLE_GENERATIVE_AI_API_KEY`) for live agent turns

### 1. Official Organizer Dataset Download & Placement

The official dataset files are intentionally gitignored and **must not** be committed. Download the archive from the official organizer URL:

`https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip`

Extract the archive and place these **three JSON files** directly under `data/raw/`:

- `data/raw/restaurants.json`
- `data/raw/dishes.json`
- `data/raw/intents.json`

### 2. Key Environment Variables (Placeholders Only)

See [.env.example](./.env.example) for the complete list:

| Variable                                 | Scope            | Example / Note                                                                     |
| ---------------------------------------- | ---------------- | ---------------------------------------------------------------------------------- |
| `DATABASE_URL` / `DIRECT_URL`            | API / DB scripts | Neon pooled / direct PostgreSQL URLs                                               |
| `BETTER_AUTH_SECRET`                     | API              | Random string `>= 32` chars (`openssl rand -hex 32`)                               |
| `BETTER_AUTH_URL` / `WEB_ORIGIN`         | API              | `http://localhost:4000` / `http://localhost:3000` (prod URLs on Railway)           |
| `GOOGLE_GENERATIVE_AI_API_KEY`           | API only         | Server-side Gemini key (never exposed to browser)                                  |
| `GEMINI_MODEL` / `GEMINI_THINKING_LEVEL` | API only         | `gemini-3.5-flash-lite` (final eval model) / `minimal`                             |
| `MCP_SERVER_URL`                         | API only         | Optional — auto-derives `http://127.0.0.1:<PORT>/mcp`                              |
| `TRUST_PROXY_HOPS`                       | API only         | Defaults to `1` in `production`, `0` in dev/test                                   |
| `API_UPSTREAM_URL`                       | Web server only  | `http://127.0.0.1:4000` (Railway URL on Vercel; leave `NEXT_PUBLIC_API_URL` unset) |

### 3. Isolated Test Database Configuration (Required for Live Tests & Evals)

Integration tests, Playwright E2E, and `pnpm eval:run` **refuse** to fall back to `DATABASE_URL` or `DIRECT_URL` (`apps/api/src/integration/test-db-guard.ts`). Create a **separate Neon branch** for testing, apply migrations + seed it, and set in `.env`:

```env
RUN_DB_INTEGRATION_TESTS=true
TEST_DATABASE_URL=postgresql://<user>:<pass>@<test-branch-host>.neon.tech/<db>?sslmode=require
```

### 4. Fresh-Clone Setup — Windows (PowerShell)

```powershell
git clone https://github.com/sameervarshney03/twiggy-genie.git
cd twiggy-genie
pnpm install --frozen-lockfile
Copy-Item .env.example .env
# Edit .env with your Neon URLs, BETTER_AUTH_SECRET, and Gemini key

# Download and extract the official dataset into data/raw/
New-Item -ItemType Directory -Force -Path data\raw | Out-Null
Invoke-WebRequest `
  -Uri "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip" `
  -OutFile "$env:TEMP\twiggy_genie_v1.zip"
Expand-Archive -Path "$env:TEMP\twiggy_genie_v1.zip" -DestinationPath "$env:TEMP\twiggy_genie_v1" -Force
Get-ChildItem "$env:TEMP\twiggy_genie_v1" -Recurse -Include "restaurants.json","dishes.json","intents.json" |
  Copy-Item -Destination "data\raw\" -Force

pnpm db:check
pnpm db:migrate
pnpm db:seed
pnpm db:verify
pnpm dev
```

### 5. Fresh-Clone Setup — Linux / macOS (Bash)

```bash
git clone https://github.com/sameervarshney03/twiggy-genie.git
cd twiggy-genie
pnpm install --frozen-lockfile
cp .env.example .env
# Edit .env with your Neon URLs, BETTER_AUTH_SECRET, and Gemini key

# Download and extract the official dataset into data/raw/
mkdir -p data/raw /tmp/twiggy_genie_v1
curl -fsSL "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip" -o /tmp/twiggy_genie_v1.zip
unzip -o /tmp/twiggy_genie_v1.zip -d /tmp/twiggy_genie_v1
find /tmp/twiggy_genie_v1 -type f \( -name "restaurants.json" -o -name "dishes.json" -o -name "intents.json" \) -exec cp {} data/raw/ \;

pnpm db:check && pnpm db:migrate && pnpm db:seed && pnpm db:verify
pnpm dev
```

### Fresh Account Signup

Open `https://twiggy-genie-red-one.vercel.app` (or `http://localhost:3000`), click **Create account**, register any email + password (`>= 8` chars; `@eval.twiggy-genie.invalid` is reserved and blocked), complete the onboarding preferences (city, diet, allergens, default budget), and chat with Twiggy Genie.

### Verification & Reproduction Commands

```powershell
pnpm format:check       # Prettier check
pnpm lint               # ESLint across workspace
pnpm typecheck          # Build shared/db + typecheck all 4 packages
pnpm test               # 208 offline unit & evaluator regression tests
pnpm test:integration   # 18 live DB + MCP SDK tests (requires isolated TEST_DATABASE_URL)
pnpm test:e2e           # 2 Playwright E2E journeys (mock LLM + isolated TEST_DATABASE_URL)
pnpm eval:validate      # Offline validation of all 40 intents & SHA-256 dataset hashes
pnpm eval:run           # Full 40-intent live eval (isolated TEST_DATABASE_URL + Gemini key)
pnpm build              # Production build across all 4 packages
```

---

## Security Design

- **Hard server-side guardrails:** Diet, normalized allergens, dish-name conflict checks (`Fish Fry`, `Prawn`, etc.), closed-restaurant blocking, strict/inclusive budgets, and `>₹2,000` two-round confirmation enforced inside PostgreSQL transactions — never delegated solely to LLM prompts.
- **Confirmation binding:** `confirmation_id` values are server-generated, expiring (`5 min`), single-use, user-bound, `cart_version`-bound, SHA-256 snapshot-digest-bound, and **stripped** from LLM tool views and public conversation DTOs.
- **Prompt-injection defense:** `restaurants.description` is **omitted** from SQL `SELECT` projections and API/MCP DTOs (8 verified injected restaurants: `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- **Token & log safety:** Eval tokens stored strictly as SHA-256 hashes; internal MCP tokens expire quickly and are revoked in `finally`; `streamText({ onError })`, Pino `REDACT_PATHS`, and `sanitizeErrorForLog()` redact API keys, DB URLs, bearer tokens, prompts, `requestBodyValues`, `responseBody`, and confirmation IDs.
- **Deployment safety:** `TRUST_PROXY_HOPS` (`1` in prod, never `true`), fail-closed `API_UPSTREAM_URL` same-origin proxy, strict path prefix allowlist (blocks `/api/mcp`), and CSRF `Origin` validation.

---

## Known Limitations

- Raw dataset (`data/raw/`) and raw eval outputs (`eval-results/`) are intentionally gitignored; local DB seeding/verification requires placing `data/raw/*.json` locally.
- Authentic dataset gaps preserved verbatim: `0` biryani dishes in Pune/Delhi, `0` Desserts restaurants/dishes in Mumbai/Hyderabad, `430` zero-spice dishes (`spice_level: 0`), `93` `Fish Fry` dishes missing a `fish` allergen tag, and missing `"Spice House 7"`.
- In-memory `internal-mcp-auth.ts` and `ProviderQuotaGuard` require **`1` Railway replica**.
- Official 40-intent benchmark contains only `13` unique templates; `55/56` turns resolved deterministically and only `#2` hit Gemini.
- Known peer dependency warning: `better-call@1.4.6` declares `zod@^4.0.0` while the workspace pins `zod@3.25.76`.
- Voice ordering is not implemented; no live secondary LLM provider failover is configured.

---

## Documentation & AI Usage

- **AI Assistance Log:** [AI_USAGE.md](./AI_USAGE.md)
- **Architecture:** [ARCHITECTURE.md](./ARCHITECTURE.md)
- **Deployment Guide:** [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)
- **MCP Contract & Setup:** [docs/MCP_CONTRACT.md](./docs/MCP_CONTRACT.md) · [docs/MCP_SETUP.md](./docs/MCP_SETUP.md)
- **Sanitized Final Evaluation Summary:** [docs/evaluations/2026-12-27-final-eval-summary.md](./docs/evaluations/2026-12-27-final-eval-summary.md)
- **Round 2 Walkthrough Prep:** [docs/WALKTHROUGH_PREP.md](./docs/WALKTHROUGH_PREP.md)
- **Build Log & Decisions:** [BUILD_LOG.md](./BUILD_LOG.md) · [DECISIONS.md](./DECISIONS.md)
