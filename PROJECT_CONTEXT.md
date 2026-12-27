# PROJECT_CONTEXT.md — Twiggy Genie

## Overview

Twiggy Genie is a solo AccioJob / India AI Open (Round 2) hackathon submission: an AI-powered food ordering platform composed of:

1. **Twiggy Commerce API** (`apps/api`)
2. **Authenticated Remote MCP Server** mounted at `/mcp` (Streamable HTTP, planned Phase 3)
3. **Genie Web Application** (`apps/web`, Next.js App Router + Gemini via Vercel AI SDK consuming the same MCP tools)

- **Repository:** `sameervarshney03/twiggy-genie`
- **Deadline:** 27 December 2026
- **Current Phase Completed:** Recommendation Quality, Continuation Fast Path & Deployment Readiness Pass
- **Next Phase:** Phase 5B — Reproducible 40-Intent Evaluations & Production Deployment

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

- **Phase 2C (Implemented; migrations `0000` & `0001` verified on both primary & testing DBs):**
  - Additive migration `0001_low_electro.sql` (`carts.active_constraints`, `order_confirmations.round`, `order_confirmations.parent_confirmation_id`).
  - Persistent order-level narrowing constraints (omitted fields preserved; relaxing non-profile limits requires `reviseExisting: true`; permanent profile diet/allergens never weakened).
  - Transactional `CartService` (`GET/POST/PATCH/DELETE /api/cart*`): add/set mode, atomic replace, single-restaurant policy, `cart_version` bumping + pending preview invalidation, `expectedCartVersion` optimistic concurrency.
  - Transactional `CheckoutOrderService` (`POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:orderId`, `GET /api/orders/:orderId/track`, `POST /api/orders/:orderId/cancel`): canonical SHA-256 snapshot digest, 5-min TTL, server-enforced two-round challenge (`>INR 2,000` / `>defaultBudget`, NO bypass boolean), global lock ordering, immutable `order_items` snapshots, restart-safe lazy lifecycle simulator (`0s/15s/30s/60s/90s`), cancellation cutoff (`PLACED`/`ACCEPTED` only).

- **Phase 3 (Implemented — authenticated remote MCP server at `/mcp`):**
  - Installed `@modelcontextprotocol/sdk@1.32.3` in `@twiggy/api` (compatible with workspace `zod@3.25.76`).
  - Implemented `apps/api/src/mcp/mcp-schemas.ts`, `mcp-errors.ts`, `mcp-server.ts`, `mcp-router.ts`, and `smoke.ts` (`pnpm mcp:smoke`).
  - Stateless Streamable HTTP (`POST /mcp`, `sessionIdGenerator: undefined`, `enableJsonResponse: true`; `GET`/`DELETE` return `405`).
  - Bearer-only auth (`Authorization: Bearer <token>`, **zero cookie fallback**), untrusted browser `Origin` rejected (`403`), fresh per-request `McpServer` + transport bound to verified `req.auth.userId`, cleaned up on response close.
  - Exact 8 mandated tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) with strict `.strict()` input schemas, object output schemas, accurate annotations (`preview_order` is `readOnlyHint: false`), and structured `ADDITIONAL_CONFIRMATION_REQUIRED` challenge handling in `place_order` (`orderCreated: false`, replacement round-2 `confirmation_id` preserved, never auto-retried).
  - Full contract & setup docs: `docs/MCP_CONTRACT.md`, `docs/MCP_SETUP.md`.

- **Phase 4A (Implemented — Gemini agent foundation & authenticated MCP client):**
  - Installed `ai@7.1.20` and `@ai-sdk/google@4.0.149` in `@twiggy/api` (peer `zod: ^3.25.76 || ^4.1.8` — zero new peer warnings!).
  - Implemented `apps/api/src/agent/`: `agent-schemas.ts`, `internal-mcp-auth.ts` (60s SHA-256 hashed internal tokens, zero synthetic eval users, revoked in `finally`), `approval-gate.ts`, `provider.ts` (`createGoogle`, safe 429/error scrubbing, non-double-counting usage tracker, `costStatus: "unavailable"`), `prompts.ts` (static prompt + minimal dynamic context), `conversation-store.ts` (bounded per-user in-memory store), `mcp-client.ts` (official SDK `Client` + `StreamableHTTPClientTransport`, exact 8-tool verification, Gemini schema sanitizer, compacting & `confirmation_id` stripping), `agent-orchestrator.ts` (`isStepCount(5)`, `maxToolCalls: 8`, sequential mutation mutex, duplicate guard, approval/cancel/clear intent gates, truthful post-mutation error recovery), `agent-router.ts` (`POST /api/agent/chat`), `check.ts` (`pnpm agent:check`), and `smoke.ts` (`pnpm agent:smoke`).
  - **Phase 4A.1 (Verified live end-to-end with real `gemini-3.6-flash` + real `/mcp` + isolated Neon DB):**
  - Added `GEMINI_THINKING_LEVEL=minimal` (`providerOptions.google.thinkingConfig = { thinkingLevel: "minimal", includeThoughts: false }`; no conflicting `thinkingBudget`).
  - Reduced `reasoningTokens` to **`0`** across both live smoke scenarios (`input: 5,171 / output: 403` on search; `input: 2,174 / output: 25` on clarification).
  - Optimized model-facing payload bytes offline: static prompt `2,339 → 1,490` (`-36.3%`), dynamic context `282 → 149` (`-47.2%`), bridged tool schemas `8,605 → 4,338` (`-49.6%`, `bad: []` on all 7 tools).
  - Added monotonic `timings`, safe nested `errorDiagnostic` (9 categories including `INVALID_TOOL_SCHEMA`, `QUOTA_EXHAUSTED`, `PROVIDER_UNAVAILABLE`), AI SDK v7 `outputTokenDetails.reasoningTokens` extraction, and internal MCP token TTL safety margin (`timeoutMs + 15s = 75s`, revoked in `finally`).
  - Live `pnpm agent:smoke` **PASSED** (`exit 0`, `internalTokensRemaining: 0`):
    - Scenario A (`"Find spicy veg food under 300 in 30 minutes"`): `60,956ms TIMEOUT` → **`25,150ms` `HTTP 200 completed`**, real `search_restaurants` (`385ms`), 5 verified veg/peanut-free/₹<300/≤30m/spice≥3 dishes.
    - Scenario B (`"something nice"`): `3,072ms PROVIDER_ERROR` → **`21,593ms` `HTTP 200 clarification_needed`**, 1 Hinglish clarifying question, `0` tool calls.
  - Root cause confirmed by monotonic timings: `~97%` of end-to-end latency is Gemini API inference (`9.6s + 14.8s` on Scenario A; `21.0s` on Scenario B), vs `<0.7s` total for DB/auth/MCP/tool execution.

- **Phase 4B + 4C (Implemented — persistent conversations, approval FSM, SSE streaming & live order tracking):**
  - Additive Drizzle migration `packages/db/drizzle/0002_late_drax.sql` (`conversations`, `conversation_messages`, 15 tables total) applied to **isolated Neon testing branch only** (production DB migration pending manual `pnpm db:migrate`).
  - Shared frontend-ready schemas exported from `packages/shared/src/agent-schemas.ts` (`APPROVAL_STATES`, `SSE_EVENT_TYPES`, `SseEventEnvelope`, `OrderStreamEvent`, `ConversationSummaryDto`, `ConversationMessageDto`).
  - Persistent `createDrizzleConversationRepository` with DB-backed turn lease locks (`processing_lock_until` + `processing_token`, zero open PG tx during Gemini calls), `clientMessageId` idempotency, strict per-user ownership, pagination, and order-preserving archiving (`last_order_id ON DELETE SET NULL`).
  - Conversation REST API (`POST/GET/DELETE /api/conversations*`, `GET /api/conversations/:id/messages`).
  - 5-state approval FSM (`IDLE`, `AWAITING_CLARIFICATION`, `AWAITING_ORDER_APPROVAL`, `AWAITING_ADDITIONAL_APPROVAL`, `ORDER_PLACED`), Hinglish/English approval/decline/edit/injection gates, and deterministic fast paths (`APPROVE_PENDING`, `DECLINE_PENDING`, `VIEW_CART`, `TRACK_LAST_ORDER`, `CLARIFY_MISSING_ITEM`) still executing commerce calls through MCP.
  - Real Vercel AI SDK `streamText()` SSE endpoint (`POST /api/agent/chat/stream`) with monotonic `seq`, `15s` heartbeats, disconnect abort/cleanup, `ttfeMs`/`ttftMs` tracking, and mid-stream `{ type: "error" }` propagation fix.
  - Live authenticated order tracking SSE (`GET /api/orders/:orderId/stream`) scheduled around exact transition timestamps (`15s/30s/60s/90s`), closing on `DELIVERED`/`CANCELLED`/disconnect.
  - Complete frontend handoff contract: `docs/FRONTEND_CONTRACT.md`.

- **Phase 5A (Complete — functional frontend, timeout recovery & Playwright E2E verified):**
  - Added `PublicPendingApprovalSummary` (`packages/shared/src/agent-schemas.ts`) returned safely on `GET /api/conversations/:id` (never exposes raw `confirmationId`).
  - Added `recovered_with_results` status + `buildGroundedSearchFallback()` + `fallbackUsed` tracking + enriched recommendation metadata (`rating`, `jainFriendly`, `declaredAllergens`, `withinDefaultBudget`, `cuisine`, `isOpen`) in `apps/api/src/agent/`.
  - Fixed `finishTurn` SSE `response_completed` payload to emit `turnStatus`, `fallbackUsed`, `pendingApproval`, `lastOrderId`, and `approvalState` (caught by Playwright E2E!).
  - Built complete Next.js 15 App Router frontend (`apps/web`): Light (`#FAF9F6`/`#FFFFFF`/`#E04615`) + warm Charcoal Dark (`#151412`/`#1E1C19`/`#FF6B3D`) design system, `lucide-react`, `motion/react` w/ `<MotionConfig reducedMotion="user">`, local dish-family imagery (`apps/web/public/images/` w/ honest `PROVENANCE.md`), Better Auth cookie login/signup, explicit onboarding gate, 3-region desktop workspace + mobile drawer/bottom sheet, SSE chat streaming + result-first recovery, expandable MCP tool traces, two-round high-value approval card, live order tracking SSE + cancellation, order history, and preferences editor.
- **Phase 5A.1 (Complete — design refinement, budget audit, result-first search & E2E verified):**
  - Root cause of Phase 5A dark-mode screenshot (`₹341`/`₹343`/`₹409` under `"Spicy veg under ₹300"`): `tests/e2e/api-server.ts` mock handler for `"timeout recovery"` sent `search_restaurants({ limit: 5 })` without budget filters while conversation title remained `"Spicy veg under ₹300"`. Fixed mock handler + propagated `appliedConstraints` from `search_restaurants` cards into `POST /api/cart/items` so clicking **`+`** past active limits deterministically triggers `EXPLICIT_BUDGET_EXCEEDED`.
  - Implemented Result-First single-step search (`isSimpleSearchRequest`, `stopWhen: [isStepCount, shouldStopResultFirst]`, `responseSource: "grounded_search"`) in `agent-orchestrator.ts` — simple searches complete in **1** Gemini step instead of 2; complex comparison/edit/order queries continue to step 2. Stale prior-turn recommendations are never reused on failed turns.
  - Replaced mixed photo/SVG cards with **13 cohesive original AI-generated editorial photographs** (`1,653 / 3,000` dishes = `55.1%`, 25/47 base families) + honest theme-aware neutral category tiles for the 22 unphotographed families (after model quota hit HTTP `429`).
  - Redesigned login/signup (full-bleed hero photo, zero developer text), onboarding (removed `"Step 1 of 1"`, diet icons, accessible white-check allergen chips, budget presets), empty chat discovery homepage (`"Hey, <firstName>"`, centered composer, 4 category tiles, empty desktop cart hidden), sidebar account menu (initials avatar, no synthetic email), recommendation cards (inline cart quantity stepper + mobile horizontal snap carousel), cart panel (thumbnails, consolidated warnings), consumer-friendly approval card, and order tracking (`"Demo mode · Order updates are accelerated."`).

### Completed (Pre-Deployment Reliability & Security Hardening)

- **Official 40-intent baseline (`eval-results/report-full-2026-12-26T16-32-34-045Z.{json,md}`, commit `5624cdc`):** `25 / 40` (`62.5%`) passed, `15` failed (`11` daily quota exhaustion, `1` timeout `#7`, `3` missing catalogue `#5, #20, #34`), `34 / 40` `VERIFIED_COMPLIANT`, `6` `UNASSESSED`, `0` recorded constraint violations, `12 / 12` supplemental safety checks. _(Original baseline preserved unchanged — no predicted improvements claimed as measured.)_
- **Deterministic `PREVIEW_ORDER` & duplicate-approval guard:** `isExplicitPreviewOrderMessage()` and `PREVIEW_ORDER` fast path execute real HTTP `/mcp` `preview_order` with `0` Gemini calls while rejecting conditional/negated/question/edit/auto-confirm prompts and handling empty carts and post-checkout repeated affirmatives (`ORDER_PLACED`) safely.
- **Meal-occasion contextual modifiers:** `assessHighConfidenceSearchIntent()` accepts `breakfast`, `lunch`, `dinner`, and `evening snack` only when concrete supported filters are present, while excluding `light` from `STRICT_HIGH_CONFIDENCE_CUISINE_MATCHERS` so subjective modifiers (`light`, `comforting`, `nutritious`, `high protein`) stay with Gemini.
- **Gemini daily quota cooldown:** `createProviderQuotaGuard()` trips process-local cooldown only on confirmed `QUOTA_EXHAUSTED` (respecting `Retry-After` and `RetryInfo.retryDelay`), not RPM `RATE_LIMITED` or `503 PROVIDER_UNAVAILABLE`, and auto-clears after expiry while all deterministic paths keep working.
- **Same-origin Next.js API proxy:** `apps/web/src/lib/proxy-core.ts` + `apps/web/src/app/api/[...path]/route.ts` (`runtime = "nodejs"`, `dynamic = "force-dynamic"`) with strict prefix allowlist (blocks `/api/mcp`), CSRF `Origin` validation, multi-cookie `getSetCookie()` forwarding, unbuffered SSE pass-through, fail-closed `API_UPSTREAM_URL`, and `API_BASE_URL` defaulting to `""`.
- **Railway readiness:** `TRUST_PROXY_HOPS` (`1` in prod, `0` in dev/test; never `true`), `server.listen(env.PORT, "0.0.0.0")`, auto-derived loopback `MCP_SERVER_URL` (`http://127.0.0.1:${PORT}/mcp`), and rejection of unexpanded `${PORT}` placeholders.
- **Sanitized structured logging:** Added `streamText({ onError })`, expanded Pino `REDACT_PATHS` (`requestBodyValues`, `responseBody`, `systemInstruction`, `contents`, `confirmationId`, etc.), and sanitized `error-handler.ts` across all environments.

### Pending

- Re-run live 40-intent eval with the fixed `selectConfirmationCandidateDish` runner logic (optional post-submission improvement; original `2026-12-27` report is preserved unmodified).
- Verify Incognito signup/login/logout and SSE streaming manually against live production URLs (`https://twiggy-genie-red-one.vercel.app` and `https://twiggyapi-production-bdc9a223.up.railway.app`).

### Final Audited Evaluation & Live Deployment (`2026-12-27`)

- **Live URLs:** Frontend `https://twiggy-genie-red-one.vercel.app`, Backend `https://twiggyapi-production-bdc9a223.up.railway.app`, MCP `https://twiggyapi-production-bdc9a223.up.railway.app/mcp` (GitHub repo `sameervarshney03/twiggy-genie` verified **public**).
- **Primary corrected 40-intent benchmark (`full-2026-12-27T06-09-31-911Z`, commit `f927323`, `gemini-3.5-flash-lite`):** **`35 / 40` (`87.5%`)** task success (`5` genuine catalogue-gap failures: `#5`, `#15`, `#20`, `#29`, `#34`), **`39 / 40`** `VERIFIED_COMPLIANT` (`#5` `UNASSESSED`), **`0`** violations, **`49`** MCP tool calls (`1.225` avg), **`6,252.425ms`** avg / **`4,664.5ms`** median / **`17,315ms`** P95, **`55`** deterministic vs **`1`** LLM turn (`#2`: `2,318` tokens, `$0.00` free tier), **`12 / 12`** supplemental safety checks.
- **Historical baselines preserved:** `full-2026-12-26T16-32-34-045Z` (`5624cdc`, `gemini-3.6-flash`: `25/40`, `62.5%`, `11` quota failures) and `full-2026-12-27T05-51-32-978Z` (`1f76f3e`, `gemini-3.5-flash-lite`: `37/40`, `92.5%`, pre-fix `#15`/`#29` runner staging).
- **Sanitized version-controlled summary:** [docs/evaluations/2026-12-27-final-eval-summary.md](./docs/evaluations/2026-12-27-final-eval-summary.md).

## Current Notes & Blockers

- Peer dependency warning (known issue): `better-call@1.4.6` declares `zod@^4.0.0` while workspace pins `zod@3.25.76`. Continue monitoring during Phase 4 AI SDK work.
- Read-only check confirmed **all 3 migrations (`0000`, `0001_low_electro.sql`, and `0002_late_drax.sql`) and all 15 public tables** are now applied on the **primary DB** as well as the isolated testing branch. See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md).
- `GOOGLE_GENERATIVE_AI_API_KEY` is present in local `.env` (never inspected or logged; used starting Phase 4).
- Manual MCP Inspector GUI check was not executed during Phase 3; automated verification uses real `@modelcontextprotocol/sdk` `Client` + `StreamableHTTPClientTransport`.

## Resuming Work in a New Conversation

1. Read `AGENTS.md`, `PROJECT_CONTEXT.md`, and latest `BUILD_LOG.md`.
2. Run `git status` and `git log -n 5 --oneline`.
3. All **3** Drizzle migrations (`0000`, `0001_low_electro.sql`, `0002_late_drax.sql`) are already applied on both the primary DB and the isolated testing branch. **Phase M6 evaluation harness (`evals/`) + general reliability pass complete**: second live 5-case smoke run (`smoke-2026-12-26T16-05-27-669Z`) scored **`4/5` (`80%`)** task pass (`avgLatencyMs: 20,316ms`, median `4,631ms`, `0` Turn-1 timeouts/errors, only `#5` failed honestly due to missing Pune `Paneer Biryani`) and **`12/12`** separate supplemental safety checks. Full 40-intent run pending.
