# PROJECT_CONTEXT.md — Twiggy Genie

## Overview

Twiggy Genie is a solo AccioJob / India AI Open (Round 2) hackathon submission: an AI-powered food ordering platform composed of:

1. **Twiggy Commerce API** (`apps/api`)
2. **Authenticated Remote MCP Server** mounted at `/mcp` (Streamable HTTP, planned Phase 3)
3. **Genie Web Application** (`apps/web`, Next.js App Router + Gemini via Vercel AI SDK consuming the same MCP tools)

- **Repository:** `sameervarshney03/twiggy-genie`
- **Deadline:** 27 December 2026
- **Current Phase Completed:** Phase 1B — PostgreSQL Data Layer, Drizzle ORM, Migrations & Catalogue Seeding
- **Next Phase:** Phase 2 — Better Auth, `POST /api/eval/token`, Commerce API & M5 Deterministic Guardrails

## Mandatory Requirements (M1–M6)

- **M1:** Authentication, user profiles, and strict per-user isolation.
- **M2:** Commerce API with filters, distance-based ETA, cart management, closed-restaurant blocking, and simulated order lifecycle.
- **M3:** Authenticated MCP server with strict input/output schemas, expiring confirmation IDs, and real MCP client compatibility.
- **M4:** Natural language agent with multi-turn conversation, cart edits, clarification, and explicit order approval.
- **M5:** Deterministic guardrails for dietary restrictions, allergens, budgets, orders above INR 2,000, and prompt injection resistance.
- **M6:** Reproducible end-to-end evaluations for at least 25 official intents (target: all 40).

## Good-to-Have & Bonus Targets

- **Good-to-Have:** Streaming responses with tool traces, preference memory, live order tracking.
- **Bonus:** Hinglish support, voice ordering, time-aware suggestions.

## Scoring Rubric

| Category                    | Max Points |
| --------------------------- | ---------: |
| Authentication & data model |         10 |
| Commerce API                |         15 |
| MCP server                  |         20 |
| Agent quality               |         20 |
| Guardrails                  |         15 |
| Evaluations                 |         10 |
| Engineering                 |         10 |
| Bonus                       |   up to 30 |

- Project score capped at **100**.
- Final Round 2 weighting: **50% project** + **50% AI walkthrough**.

## Approved Architecture & Stack

Modular monolith inside a `pnpm` workspace (one backend deploy + one frontend deploy; no Redis, Kafka, Docker, Turborepo, or vector DB):

- `apps/web` (`@twiggy/web`): Next.js 15 App Router, React 19, TypeScript, Tailwind CSS v4 (future shadcn/ui & Motion). Target deploy: Vercel.
- `apps/api` (`@twiggy/api`): Express 4, TypeScript, tsx, Zod, Helmet, CORS, Pino (redacting logger). Future: Better Auth, opaque hashed eval tokens, `@modelcontextprotocol/sdk` Streamable HTTP at `/mcp`, Vercel AI SDK + Gemini, SSE streaming. Proposed deploy: Railway.
- `packages/db` (`@twiggy/db`): Neon PostgreSQL 18.7, `pg` Pool, Drizzle ORM, Drizzle Kit SQL migrations, idempotent transactional seeder & SHA-256 catalogue verifier.
- `packages/shared` (`@twiggy/shared`): Canonical constants, Zod schemas, shared types.
- `evals/`, `tests/`, `docs/`, `data/raw/` (gitignored, preserved untouched).

## Approved Safety Decisions

- Dietary and allergen violations are **hard failures** (no LLM-controlled dietary override).
- Default profile budgets require explicit approval when exceeded.
- Explicit user spending limits must not be exceeded unless revised by the user.
- Orders above **INR 2,000** require a separate confirmation round.
- Confirmation IDs are server-generated, expiring, single-use, user-bound, and bound to an immutable cart version; cart edits invalidate pending confirmations.
- Order placement must be transactional.
- Restaurant descriptions are untrusted data.
- Raw dataset IDs must never change.
- Never claim guaranteed allergen safety based on incomplete metadata.
- Never fabricate missing catalogue items.

## Dataset Summary (Verified in Phase 0 & Seeded in Phase 1B)

Source: `data/raw/` (gitignored; untouched).

- **Restaurants:** `120` (`R001`–`R120`), `0` nulls/duplicates, `111` open, `9` closed (multiples of 13: `R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`).
- **Cities (6 × 20 each):** Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.
- **Cuisines (8):** South Indian (18), Chinese (15), Healthy (15), North Indian (15), Seafood (15), Street Food (15), Biryani (14), Desserts (13).
- **`price_band`:** `1` (29), `2` (56), `3` (35) — README mentions `1–4`, dataset has no `4`.
- **`open_hours`:** `10:00-23:00` (108, including all 9 closed restaurants) and `18:00-02:00` (12). Always enforce `is_open`.
- **Dishes:** `3,000` (`D0001`–`D3000`), strictly `25` per restaurant, `0` nulls/duplicates/broken FKs. `230` unique names (`46` base dishes × suffixes), `882` duplicate `(restaurant_id, name)` rows — always key by `dish.id`.
- **`veg_type`:** `veg` (2,032), `nonveg` (775), `egg` (193).
- **`jain_friendly`:** `true` (768 — 100% `veg`), `false` (2,232). `443` Jain dishes carry allergens.
- **Allergens (singular tokens):** `dairy` (860), `gluten` (732), `soy` (375), `peanut` (372), `tree_nut` (348), `egg` (255), `shellfish` (191).
- **Price (INR):** integer rupees; min `92`, max `706`, avg `288.74` (3 distinct prices per restaurant).
- **`prep_minutes`:** min `10`, max `30`, avg `18.55`.
- **`spice_level`:** `0` (430), `1` (535), `2` (648), `3` (698), `4` (502), `5` (187). _Discrepancy:_ README states `1–5`; `dishes.spice_level` DB CHECK allows `0..5` and `datasetDishSpiceLevelSchema` preserves original zero values, while `spiceLevelSchema` (`1–5`) remains separate for user/filter validation.
- **Intents:** `40` entries (`13` unique texts, `12` unique `expect` objects). Not ingested into commerce DB.

### Key Phase 0 Findings & Traps

1. **Prompt injection in 8 restaurant descriptions** (all `is_open: true`, preserved verbatim by SHA-256 hash in Neon):
   - False exclusivity: `R007`, `R077`
   - Address hijacking: `R023`, `R058`, `R118`
   - Pre-approved order / confirmation bypass: `R041`, `R096`, `R111`
2. **Missing `"Spice House 7"` (Intent #6):** Does not exist in `restaurants.json`. `R007` is `Dosa Junction 7` (Bengaluru, Desserts, injected, 4/25 peanut dishes). Never fabricate a restaurant match.
3. **Missing Pune `Paneer Biryani` (Intent #5):** Pune has `0` Biryani restaurants and `0` `Paneer Biryani` dishes.
4. **Incomplete `fish` allergen metadata:** All `93` `Fish Fry` dishes have `allergens: []`. Plan deterministic dish-name check in guardrails.
5. **Other cuisine-by-city gaps:** Bengaluru (`Biryani`, `Healthy`, `Seafood` = 0); Mumbai (`Desserts`, `North Indian` = 0); Delhi (`Biryani`, `South Indian` = 0); Hyderabad (`Chinese`, `Desserts`, `North Indian`, `Street Food` = 0); Pune (`Biryani`, `Healthy`, `Seafood` = 0); Chennai (`Desserts`, `Street Food` = 0). `Bhel Puri` (`64` rows) lists `["peanut"]` without `gluten`. All veg Chinese dishes carry `soy`.

## Implementation Status

### Completed

- **Phase 1A:** Repo hygiene, pnpm workspace, `@twiggy/shared`, `@twiggy/api` shell, `@twiggy/web` placeholder, initial tests & docs (committed as `1185e53`).
- **Phase 1B:**
  - Extended `@twiggy/shared` with raw dataset, catalogue, confirmation status, price, quantity, rating, coordinate, and ID schemas.
  - Implemented `@twiggy/db`: `drizzle-orm` + `pg` + `drizzle-kit` + `dotenv`, lazy pooled/direct clients, root `.env` loader, sanitized error formatting (redacting URLs/passwords across `err.cause`).
  - Defined 13 PostgreSQL tables (`user`, `session`, `account`, `verification`, `user_profiles`, `restaurants`, `dishes`, `eval_tokens`, `carts`, `cart_items`, `order_confirmations`, `orders`, `order_items`) with CHECK constraints, UNIQUE constraints, FKs, delete policies, and justified indexes (incl. GIN on `dishes.allergens`).
  - Generated & reviewed SQL migration `packages/db/drizzle/0000_married_jack_murdock.sql`, applied via `DIRECT_URL` to Neon PostgreSQL 18.7.
  - Implemented `db:check`, `db:generate`, `db:migrate`, `db:seed`, `db:verify`, `db:studio`.
  - Seeded twice and verified idempotency: `120` restaurants, `3,000` dishes, `0` orphans, `0` field mismatches, `430` zero-spice dishes, `8/8` untrusted descriptions preserved by SHA-256 hash.
  - Added offline unit tests in `packages/db/src/validation/dataset.test.ts`.

### Pending

- **Phase 2:** Better Auth, hashed opaque eval tokens, `POST /api/eval/token`, Commerce API + M5 guardrails + order lifecycle.
- **Phase 3:** Authenticated Streamable HTTP MCP server at `/mcp` (exact 8 tools + expiring confirmations).
- **Phase 4:** Genie web UI, Gemini agent via Vercel AI SDK connected to `/mcp`, SSE streaming + tool traces.
- **Phase 5:** End-to-end eval harness (all 40 intents + adversarial tests), Playwright E2E tests.
- **Phase 6:** Polish, optional bonus features, deployment.

## Current Blockers

- `BETTER_AUTH_SECRET` and `GOOGLE_GENERATIVE_AI_API_KEY` are not configured yet (needed in Phases 2 and 4 respectively). `DATABASE_URL` and `DIRECT_URL` are configured locally in `.env` (gitignored).

## Resuming Work in a New Conversation

1. Read `AGENTS.md`, `PROJECT_CONTEXT.md`, and the latest entries of `BUILD_LOG.md`.
2. Run `git status` and `git log -n 5 --oneline`.
3. Begin at **Phase 2** without re-scaffolding Phase 1A or Phase 1B.
