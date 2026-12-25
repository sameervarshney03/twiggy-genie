# PROJECT_CONTEXT.md — Twiggy Genie

## Overview

Twiggy Genie is a solo AccioJob / India AI Open (Round 2) hackathon submission: an AI-powered food ordering platform composed of:

1. **Twiggy Commerce API** (`apps/api`)
2. **Authenticated Remote MCP Server** mounted at `/mcp` (Streamable HTTP, planned Phase 3)
3. **Genie Web Application** (`apps/web`, Next.js App Router + Gemini via Vercel AI SDK consuming the same MCP tools)

- **Repository:** `sameervarshney03/twiggy-genie`
- **Deadline:** 27 December 2026
- **Current Phase Completed:** Phase 2C — Cart Management, Secure Confirmations, Transactional Checkout & Order Lifecycle Simulation
- **Next Phase:** Phase 3 — Authenticated Streamable HTTP MCP Server (`/mcp`, 8 exact tools)

## Mandatory Requirements (M1–M6)

- **M1:** Authentication, user profiles, and strict per-user isolation. _(Backend & live DB integration tests complete in Phase 2A; frontend UI pending Phase 4.)_
- **M2:** Commerce API with filters, distance-based ETA, cart management, closed-restaurant blocking, and simulated order lifecycle.
- **M3:** Authenticated MCP server with strict input/output schemas, expiring confirmation IDs, and real MCP client compatibility.
- **M4:** Natural language agent with multi-turn conversation, cart edits, clarification, and explicit order approval.
- **M5:** Deterministic guardrails for dietary restrictions, allergens, budgets, orders above INR 2,000, and prompt injection resistance.
- **M6:** Reproducible end-to-end evaluations for at least 25 official intents (target: all 40).

## Approved Architecture & Stack

Modular monolith inside a `pnpm` workspace (one backend deploy + one frontend deploy; no Redis, Kafka, Docker, Turborepo, or vector DB):

- `apps/web` (`@twiggy/web`): Next.js 15 App Router, React 19, TypeScript, Tailwind CSS v4 (placeholder page; final UI pending Phase 4).
- `apps/api` (`@twiggy/api`): Express 4, TypeScript, tsx, Zod, Helmet, CORS, Pino (redacting logger), **Better Auth 1.7.32**, opaque SHA-256 hashed eval tokens, profile API, unified `requireAuth` middleware. Future: Commerce API, `@modelcontextprotocol/sdk` Streamable HTTP at `/mcp`, Vercel AI SDK + Gemini, SSE streaming.
- `packages/db` (`@twiggy/db`): Neon PostgreSQL 18.7, `pg` Pool, Drizzle ORM, SQL migrations, idempotent transactional seeder & SHA-256 catalogue verifier.
- `packages/shared` (`@twiggy/shared`): Canonical constants, allergen normalization, Zod schemas, shared types.

## Dataset Summary (Verified in Phase 0, Seeded in Phase 1B)

- **Restaurants:** `120` (`R001`–`R120`), `111` open, `9` closed (multiples of 13).
- **Cities (6 × 20 each):** Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.
- **Dishes:** `3,000` (`D0001`–`D3000`), `25` per restaurant, `430` dishes with `spice_level = 0`, `93` `Fish Fry` dishes missing a `fish` allergen tag.
- **Prompt injections:** `8` open restaurants (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- **Missing items:** `"Spice House 7"` does not exist; Pune has `0` `Paneer Biryani` dishes.

## Implementation Status

### Completed

- **Phase 1A (`1185e53`):** Workspace, tooling, `@twiggy/shared`, `@twiggy/api` shell, `@twiggy/web` placeholder, docs.
- **Phase 1B (`2745764`):** Neon PostgreSQL 18.7, 13-table Drizzle schema, reviewed SQL migration (`0000_married_jack_murdock.sql`), double-seed & SHA-256 verification (`120` restaurants, `3,000` dishes, `0` mismatches).
- **Phase 2A (Complete — live integration verified):**
  - Better Auth 1.7.32 mounted at `/api/auth/*` before `express.json()` (100% schema match with Phase 1B tables — no extra migration needed).
  - Reserved eval email domain (`@eval.twiggy-genie.invalid`) blocked in Better Auth signup hook.
  - `POST /api/eval/token` (public, rate-limited `120/min`, atomic transaction creating isolated user + profile + SHA-256 hashed 32-byte CSPRNG token, returns `{ token }` only, `Cache-Control: no-store`).
  - `GET /api/profile` & `PATCH /api/profile` (explicit projections, strict Zod rejecting ownership fields, allergen normalization, omitted-vs-empty preservation, paired coordinates, onboarding completeness).
  - Unified `requireAuth` middleware (invalid Bearer never falls back to cookie; conflicting identities rejected).
  - Offline unit/HTTP tests (`50/50` passed) + isolated Neon testing branch integration tests (`2/2` passed, `0` skipped, `7.71s`).

- **Phase 2B (Implemented):**
  - Centralized guardrails (`packages/shared/src/guardrails.ts`): 4×3 diet matrix + non-weakening intersection, normalized allergen union + token-bounded dish-name conflict checks (`Fish Fry`, `Prawn`, `Paneer`, etc.) + unsupported-allergen `ALLERGEN_INFORMATION_INSUFFICIENT`, availability/city isolation, integer INR budget (`strictMaxTotal` vs inclusive, `>2000` high-value flag), spice/ETA checks.
  - Haversine ETA & cached per-city centroid fallback (`packages/shared/src/eta.ts`, `20 km/h`, `ceil` travel minutes).
  - Strict query schemas & allowlisted DTOs omitting `restaurants.description` (`packages/shared/src/commerce-schemas.ts`).
  - Single-JOIN PostgreSQL repository + reusable `CatalogueService` enforcing same-dish matching, deterministic lexicographic ranking, closed-restaurant blocking, and honest no-match + safe alternatives.
  - Authenticated REST endpoints: `GET /api/restaurants`, `GET /api/restaurants/:restaurantId`, `GET /api/restaurants/:restaurantId/menu`, `GET /api/dishes/search`.
  - Offline unit/HTTP tests + live Neon integration tests (`commerce-flow.integration.test.ts`).

- **Phase 2C (Implemented; migration `0001` applied to isolated test branch only):**
  - Additive migration `0001_low_electro.sql` (`carts.active_constraints`, `order_confirmations.round`, `order_confirmations.parent_confirmation_id`).
  - Persistent order-level narrowing constraints (omitted fields preserved; relaxing non-profile limits requires `reviseExisting: true`; permanent profile diet/allergens never weakened).
  - Transactional `CartService` (`GET/POST/PATCH/DELETE /api/cart*`): add/set mode, atomic replace, single-restaurant policy, `cart_version` bumping + pending preview invalidation, `expectedCartVersion` optimistic concurrency.
  - Transactional `CheckoutOrderService` (`POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:orderId`, `GET /api/orders/:orderId/track`, `POST /api/orders/:orderId/cancel`): canonical SHA-256 snapshot digest, 5-min TTL, server-enforced two-round challenge (`>INR 2,000` / `>defaultBudget`, NO bypass boolean), global lock ordering, immutable `order_items` snapshots, restart-safe lazy lifecycle simulator (`0s/15s/30s/60s/90s`), cancellation cutoff (`PLACED`/`ACCEPTED` only).
  - Pending manual prod migration before running Phase 2C API against production DB: `pnpm db:migrate`.

### Pending

- **Phase 3:** Authenticated Streamable HTTP MCP server at `/mcp` (exact 8 tools).
- **Phase 4:** Genie web UI, auth UI, Gemini agent via Vercel AI SDK connected to `/mcp`, SSE streaming + tool traces.
- **Phase 5:** End-to-end eval harness (all 40 intents) + Playwright E2E tests.
- **Phase 6:** Polish, bonus targets, deployment.

## Current Notes & Blockers

- Peer dependency warning (known issue): `better-call@1.4.6` declares `zod@^4.0.0` while workspace pins `zod@3.25.76`. Continue monitoring during Phase 3 MCP / Phase 4 AI SDK work.
- Production DB still at migration `0000_married_jack_murdock.sql`; run `pnpm db:migrate` manually when ready to deploy additive `0001_low_electro.sql` (already applied to the isolated Neon testing branch).
- `GOOGLE_GENERATIVE_AI_API_KEY` is present in local `.env` (never inspected or logged; used starting Phase 4).

## Resuming Work in a New Conversation

1. Read `AGENTS.md`, `PROJECT_CONTEXT.md`, and latest `BUILD_LOG.md`.
2. Run `git status` and `git log -n 5 --oneline`.
3. Begin at **Phase 3** without re-scaffolding earlier phases.
