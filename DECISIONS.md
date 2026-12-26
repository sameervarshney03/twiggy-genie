# DECISIONS.md — Architecture Decision Records

Lightweight ADRs documenting approved engineering choices for Twiggy Genie.

## ADR-001: pnpm Monorepo Workspace (No Turborepo)

- **Status:** Accepted (Phase 1A)
- **Context:** Solo developer building `web`, `api`, `db`, and `shared` in TypeScript before 27 Dec 2026.
- **Decision:** Use a plain `pnpm` workspace (`apps/*`, `packages/*`) with topological `pnpm -r build` and no Turborepo/Nx layer.
- **Consequences:** Minimal configuration, fast strict installs, guaranteed `workspace:*` boundaries, zero extra orchestration tooling to debug.

## ADR-002: Modular Monolith Backend (`apps/api`)

- **Status:** Accepted (Phase 1A)
- **Context:** Commerce API, Better Auth, eval tokens, `/mcp`, agent orchestration, and SSE all require the same domain rules and transactional DB access.
- **Decision:** Run one Express 4 backend (`apps/api`) hosting REST, auth, `/mcp`, agent orchestration, and SSE; keep `apps/web` strictly decoupled from `@twiggy/db`.
- **Consequences:** One source of truth for M5 guardrails and isolation, simpler deployment on Railway.

## ADR-003: PostgreSQL Hosted on Neon

- **Status:** Accepted (Implementation in Phase 1B)
- **Context:** Requires ACID transactions for order placement, confirmation consumption, and strict relational foreign keys across restaurants, dishes, carts, and orders.
- **Decision:** Use Neon-hosted PostgreSQL with `DATABASE_URL` (pooled) and `DIRECT_URL` (migrations).
- **Consequences:** Serverless-friendly Postgres with strong transactional integrity; no separate Redis/Kafka needed.

## ADR-004: Drizzle ORM

- **Status:** Accepted (Implementation in Phase 1B)
- **Context:** Needs lightweight, SQL-transparent, strictly typed schema/migrations compatible with Neon and Zod.
- **Decision:** Use Drizzle ORM inside `packages/db`.
- **Consequences:** Minimal runtime overhead, explicit SQL queries for atomic updates (`UPDATE ... RETURNING`) and row-level user scoping.

## ADR-005: Official MCP TypeScript SDK + Streamable HTTP (`/mcp`)

- **Status:** Accepted (Implementation in Phase 3)
- **Context:** M3 requires real MCP client compatibility and authenticated remote access at `/mcp`.
- **Decision:** Use `@modelcontextprotocol/sdk` over Streamable HTTP transport with per-user bearer tokens and DB-backed state (carts, confirmations, orders).
- **Consequences:** Works cleanly with automated evaluators, external MCP clients, and the Genie web agent.

## ADR-006: Shared Commerce Logic & Single MCP Tool Surface

- **Status:** Accepted (Phase 1A contract established)
- **Context:** Evaluators test `/mcp`, while users interact via `apps/web`.
- **Decision:** Route both UI/agent workflows and MCP tool handlers through the same domain service layer in `apps/api`; keep canonical schemas/constants in `@twiggy/shared`.
- **Consequences:** Zero drift between REST, MCP, and agent behavior.

## ADR-007: Deterministic Server-Side Guardrails (Hard Failures)

- **Status:** Accepted (Phase 1A decision; enforced in Phases 2–3)
- **Context:** Phase 0 verified 8 prompt-injected restaurant descriptions, missing `fish` allergen tags, and city-cuisine gaps.
- **Decision:** Enforce dietary restrictions, allergens, closed-restaurant blocking, spending limits, and isolation deterministically in server code — never rely on LLM compliance alone, and expose no LLM-controlled override.
- **Consequences:** Prompt injections in restaurant data cannot place orders, bypass confirmations, or violate dietary safety.

## ADR-008: Expiring Single-Use Confirmation Design + >INR 2,000 Double Confirmation

- **Status:** Accepted (Implementation in Phase 3)
- **Context:** M3/M4/M5 require explicit approval, expiring confirmation IDs, and extra confirmation above INR 2,000.
- **Decision:** `preview_order` issues a server-generated, expiring, single-use confirmation ID bound to `user_id`, immutable `cart_version`, and total. Cart changes invalidate pending confirmations. Orders above INR 2,000 require a separate confirmation round. `place_order` consumes the confirmation atomically in a transaction.
- **Consequences:** Prevents replay attacks, stale-cart orders, and prompt-injection bypasses.

## ADR-009: Reproducible Evaluation Strategy

- **Status:** Accepted (Implementation in Phase 5)
- **Context:** M6 requires running ≥25 official intents (target: all 40) reproducibly.
- **Decision:** Issue opaque hashed eval bearer tokens via `POST /api/eval/token` creating isolated users, execute intents end-to-end against `/mcp`, and generate structured reports (plus synthetic tests for closed restaurants, >₹2,000 in-city order, direct `R007`/`R023`/`R041` injections, and `eggetarian` profiles).
- **Consequences:** Objective regression testing for every prompt/guardrail change.

## ADR-010: Express 4 & Zod v3 Workspace Pinning

- **Status:** Accepted (Phase 1A)
- **Context:** Compatibility with `better-auth`, `@modelcontextprotocol/sdk`, Vercel AI SDK, and middleware ecosystem.
- **Decision:** Pin Express `^4.21.2` and Zod `^3.24.4` across the workspace until full downstream compatibility for newer majors is explicitly verified.
- **Consequences:** Predictable TypeScript inference and middleware behavior.

## ADR-011: Spice Level Schema Split (Contract vs Raw Dataset)

- **Status:** Accepted (Phase 1A; implemented in Phase 1B)
- **Context:** Specification defines spice levels `1–5`, while Phase 0 discovered `430` raw dishes in `data/raw/dishes.json` have `spice_level: 0`.
- **Decision:** Export `spiceLevelSchema` (`1–5`) for canonical/user filter validation and `datasetDishSpiceLevelSchema` (`0–5`) for raw dataset ingestion and catalogue storage. The PostgreSQL `dishes.spice_level` CHECK constraint accepts `0..5` verbatim.
- **Consequences:** Honors the contract while preserving all 430 mild/sweet dishes without silent mutation.

## ADR-012: node-postgres (`pg`) with Separate Pooled vs Direct URLs

- **Status:** Accepted (Implemented in Phase 1B)
- **Context:** Neon exposes pooled (`DATABASE_URL`, PgBouncer) and direct (`DIRECT_URL`) endpoints. DDL migrations should not traverse transaction poolers, while runtime queries benefit from pooling.
- **Decision:** Use `node-postgres` (`pg.Pool`) with Drizzle ORM (`DATABASE_URL` for runtime/seed/verify, `DIRECT_URL` with `max: 1` for `drizzle-kit` and programmatic migrations). Leave TLS verification enabled.
- **Consequences:** Full ACID interactive transaction support (`FOR UPDATE`, atomic confirmation consumption) and safe DDL execution.

## ADR-013: Exact Integer Rupee Monetary Storage

- **Status:** Accepted (Implemented in Phase 1B)
- **Context:** Official dish prices are whole-rupee integers (`₹92`–`₹706`). Floating-point columns risk rounding drift on totals and >₹2,000 threshold checks.
- **Decision:** Store all monetary columns (`price_inr`, `total_amount_inr`, `unit_price_inr_snapshot`, `default_budget_inr`) as PostgreSQL `integer` representing exact INR rupees.
- **Consequences:** Exact arithmetic with zero floating-point error; clearly documented units across schema and docs.

## ADR-014: Better Auth Core Schema Compatibility (Singular Table Names)

- **Status:** Accepted (Implemented in Phase 1B)
- **Context:** Better Auth's Drizzle PostgreSQL adapter expects `user`, `session`, `account`, and `verification` with text primary keys and cascade deletes by default.
- **Decision:** Create those four tables using Better Auth's canonical column layout and `text` primary keys so Phase 2 attaches `drizzleAdapter(db, { provider: "pg", schema })` without migrations or custom ID adapters.
- **Consequences:** Zero friction wiring Better Auth in Phase 2.

## ADR-015: Transactional Batched Upsert Seeding & Hash-Based Verification

- **Status:** Accepted (Implemented in Phase 1B)
- **Context:** Raw dataset contains 120 restaurants, 3,000 dishes, and 8 prompt-injected descriptions that must be preserved verbatim without echoing payloads into logs or leaving partial imports on error.
- **Decision:** Validate the full dataset in memory before any write, execute batched `ON CONFLICT (id) DO UPDATE` inside one PostgreSQL transaction, and verify source-to-DB parity via normalized SHA-256 digests.
- **Consequences:** Idempotent, atomic seeding and safe non-echoing integrity checks.

## ADR-016: Dual Auth Model (Better Auth Sessions + Hashed Opaque Eval Tokens)

- **Status:** Accepted (Implemented in Phase 2A)
- **Context:** Browser users need secure email/password sessions while automated evaluators and future MCP clients require stateless-feeling `Authorization: Bearer <token>` credentials created via `POST /api/eval/token`.
- **Decision:** Use Better Auth (`drizzleAdapter`) mounted before `express.json()` for `/api/auth/*` cookie sessions, and issue 32-byte CSPRNG opaque bearer tokens stored only as SHA-256 digests in `eval_tokens`. Both resolve into request-scoped `req.auth = { userId, authType }`; invalid bearer headers never fall back to cookies, and conflicting identities return `401 CONFLICTING_CREDENTIALS`.
- **Consequences:** Clean unified authorization across REST, future `/mcp`, and future Genie agent with zero raw token storage.

## ADR-017: Reserved Eval Domain & Atomic Eval Provisioning

- **Status:** Accepted (Implemented in Phase 2A)
- **Context:** Synthetic evaluation users must never be claimable via human signup/recovery flows, and failed provisioning must never leave orphan user rows.
- **Decision:** Provision `user` (`eval_<uuid>@eval.twiggy-genie.invalid`), `user_profiles`, and `eval_tokens` atomically inside one DB transaction with no `account` password credential, and block that domain inside Better Auth's `databaseHooks.user.create.before`.
- **Consequences:** Strong isolation between human and evaluation accounts without extra schema migrations.

## ADR-018: Explicit Onboarding & Strict Partial Profile Updates

- **Status:** Accepted (Implemented in Phase 2A)
- **Context:** Guessing a normal user's diet or accidentally wiping allergies during a partial update would violate M5 safety principles.
- **Decision:** Return explicit `isComplete` and `missingFields` on `GET /api/profile`; require `city`, `diet`, and `defaultBudgetInr` on initial profile creation; use `.strict()` Zod schemas rejecting ownership/role fields; normalize/deduplicate allergens; and treat omitted `allergens` as "preserve existing" vs explicit `[]` as "clear intentionally."
- **Consequences:** Prevents accidental allergen loss, identity injection, and unconsented dietary assumptions.

## ADR-019: Allowlisted Model-Safe DTOs & SQL Exclusion of `restaurants.description`

- **Status:** Accepted (Implemented in Phase 2B)
- **Context:** Phase 0 verified prompt-injection payloads inside 8 restaurant descriptions. Future newly inserted descriptions could also be hostile.
- **Decision:** Exclude `restaurants.description` from model-facing SQL projections in `catalogue-repository.ts` and build explicit allowlisted DTOs in `catalogue-service.ts` (never spreading raw Drizzle rows). Raw descriptions remain preserved untouched in PostgreSQL.
- **Consequences:** Structural defense against indirect prompt injection across all restaurants, not just the 8 known IDs.

## ADR-020: Same-Dish Constraint Intersection & Deterministic Lexicographic Ranking

- **Status:** Accepted (Implemented in Phase 2B)
- **Context:** Filtering restaurants across independent attributes risks false matches (Dish A cheap, Dish B veg, Dish C fast), and non-deterministic/ML ranking hurts reproducibility.
- **Decision:** Evaluate every dish candidate through `evaluateDishEligibility` first, group only eligible dishes by `restaurantId` (guaranteeing ≥1 single dish satisfies ALL constraints), and rank lexicographically (`relevance`, `rating`, `price`, `eta`) with original ID as final tie-breaker.
- **Consequences:** Eliminates split-dish false positives and ensures reproducible search results for evals.

## ADR-021: Deterministic Haversine ETA with Cached City-Centroid Fallback

- **Status:** Accepted (Implemented in Phase 2B)
- **Context:** Evaluation users lack precise street coordinates, while README mandates `ETA = prep_minutes + travel_time`.
- **Decision:** Use exact Haversine distance (`R = 6371 km`, intermediate clamped to `[0, 1]`), configurable speed (`20 km/h` default), `travelMinutes = ceil(distanceKm / speed * 60)`, and cache a deterministic per-city restaurant centroid when `profile.lat`/`lng` are null (`locationSource: "city_centroid"`). Never invent user street coordinates.
- **Consequences:** Predictable, reproducible ETA estimates with transparent provenance metadata.

## ADR-022: Conservative Allergen Policy & Token-Bounded Dish-Name Checks

- **Status:** Accepted (Implemented in Phase 2B)
- **Context:** All 93 raw `Fish Fry` rows have `allergens: []`, and non-dataset allergens (e.g., `sesame`) are untagged.
- **Decision:** Combine profile + request allergens (never weaken), match declared tags strictly without conflating categories (`peanut` vs `tree_nut`, `fish` vs `shellfish`), apply conservative token-bounded dish-name conflict patterns for obvious ingredients, flag unsupported allergens / malformed metadata as `ALLERGEN_INFORMATION_INSUFFICIENT`, and always attach an incomplete-metadata disclaimer.
- **Consequences:** Closes verified raw-data traps while refusing to claim guaranteed allergen safety.

## ADR-023: Server-Enforced Two-Round Confirmation (No Bypass Boolean)

- **Status:** Accepted (Implemented in Phase 2C)
- **Context:** Orders `> INR 2,000` (and totals exceeding default profile budget) require a separate confirmation round; a simple `highValueConfirmed: true` boolean lets an LLM bypass approval in a single turn.
- **Decision:** Add `round` (`1 | 2`) and `parent_confirmation_id` to `order_confirmations`. Round-1 placement on challenged orders invalidates round 1, creates a new round-2 `PENDING` confirmation, returns `409 ADDITIONAL_CONFIRMATION_REQUIRED`, and creates zero orders. Explicit hard spending caps (`maxTotalInr`) cannot be bypassed by round 2.
- **Consequences:** Server guarantees separate round-trips; Genie agent / external MCP client remains responsible for collecting actual affirmative human consent on each round.

## ADR-024: Persistent Order-Level Constraints on `carts.active_constraints`

- **Status:** Accepted (Implemented in Phase 2C)
- **Context:** Relying on LLM memory risks losing explicit request constraints (`"no peanuts"`, `"under 300"`) between search, cart edit, and checkout.
- **Decision:** Persist narrowing request constraints in `carts.active_constraints` (`jsonb`). Omitted patch fields preserve existing constraints; relaxing non-profile limits requires explicit `reviseExisting: true`; permanent profile diet & allergens can never be weakened.
- **Consequences:** Deterministic constraint enforcement survives multi-turn edits and server restarts.

## ADR-025: Global Deadlock-Free Lock Hierarchy & Lazy Lifecycle Reconciliation

- **Status:** Accepted (Implemented in Phase 2C)
- **Context:** Concurrent cart creations, checkouts, and cancellations risk duplicate orders, race conditions, or deadlocks; in-memory timers break on server restarts.
- **Decision:** Acquire PostgreSQL row locks in one strict order (`user_profiles` → `carts` → `order_confirmations` → `restaurants` → `dishes` → `orders`), rely on `UNIQUE orders.confirmation_id` as a backstop, and reconcile order status lazily from persisted `created_at` (`0s/15s/30s/60s/90s` demo timings).
- **Consequences:** Zero duplicate orders under concurrent placement, zero lost state after restarts, and no background polling needed.

## ADR-026: Cancellation Cutoff Policy (`PLACED` & `ACCEPTED` Only)

- **Status:** Accepted (Implemented in Phase 2C — application design decision)
- **Context:** The official brief requires `cancel_order` but does not define an exact cutoff.
- **Decision:** Allow cancellation only during `PLACED` and `ACCEPTED` (reconciled inside a locked transaction prior to cancellation). Reject in `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED`. Repeated cancellation on an already-cancelled order is idempotent.
- **Consequences:** Prevents racing cancellations after kitchen prep begins.

## ADR-027: Stateless Streamable HTTP MCP Transport & Per-Request Server Instances

- **Status:** Accepted (Implemented in Phase 3)
- **Context:** Remote MCP server at `/mcp` must authenticate per-user bearer tokens, scale cleanly across restarts, and guarantee zero cross-user state leakage between concurrent clients.
- **Decision:** Mount `@modelcontextprotocol/sdk@1.32.3` `StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` at `POST /mcp`, return `405` on `GET`/`DELETE`, authenticate strictly via `Authorization: Bearer <token>` (zero cookie fallback), delete `req.auth` before handing the request to the SDK transport, and instantiate/close a fresh `McpServer` bound to `auth.userId` on every request.
- **Consequences:** Zero in-memory session state, clean crash resilience, zero cross-user state sharing, and full compatibility with official MCP clients.

## ADR-028: Cart Action Multiplexing Under Exact 8 Mandated MCP Tools

- **Status:** Accepted (Implemented in Phase 3)
- **Context:** The hackathon contract forbids renaming or adding extra tool names beyond the 8 mandated tools, while users need to add, set quantity, swap dishes atomically, remove items, and clear carts.
- **Decision:** Multiplex explicit typed `mode` values (`"add"` default, `"set"`, `"replace"`, `"remove"`, `"clear"`) on `add_to_cart` with strict Zod validation and clear parameter rules.
- **Consequences:** Preserves the exact 8-tool surface while supporting full multi-turn cart editing.

## ADR-029: Flat Object Output Schemas & Structured `ADDITIONAL_CONFIRMATION_REQUIRED` Challenge

- **Status:** Accepted (Implemented in Phase 3)
- **Context:** MCP requires tool `outputSchema` JSON Schemas to have `type: "object"`, and `place_order` must return both `ORDER_CREATED` and round-1 high-value/default-budget `ADDITIONAL_CONFIRMATION_REQUIRED` challenges without dropping the round-2 `confirmation_id`.
- **Decision:** Define `place_order`'s output as a flat object schema discriminated by `status` (`ORDER_CREATED` | `ADDITIONAL_CONFIRMATION_REQUIRED`) and `orderCreated` boolean, returning round-1 challenges with `isError: false`, `requiresUserApproval: true`, and the replacement round-2 `confirmation_id`.
- **Consequences:** Broad MCP client/Inspector compatibility and lossless propagation of separate human approval rounds.

## ADR-030: Short-Lived In-Process Internal MCP Credentials for Web Users

- **Status:** Accepted (Implemented in Phase 4A)
- **Context:** `POST /mcp` requires `Authorization: Bearer <token>`, while Better Auth web users authenticate via HTTP-only cookies. Creating synthetic evaluation users for every web user turn would pollute the `user` and `eval_tokens` tables.
- **Decision:** Issue 60-second SHA-256 hashed internal MCP bearer tokens (`tgimcp_...`) scoped to the verified `auth.userId`, verified inside `mcp-router.ts`, and revoked immediately inside `finally` at the end of every agent turn.
- **Consequences:** Zero synthetic eval user pollution, zero DB token row bloat, identical `/mcp` guardrail enforcement for web and external clients. (Note: single-instance monolith assumption; multi-replica scale-out would move this store to shared storage.)

## ADR-031: Server-Enforced Minimum Approval Gate & Hidden `confirmation_id`

- **Status:** Accepted (Implemented in Phase 4A)
- **Context:** LLMs can be prompt-injected or misinterpret conditional edits (`"Yes, but make it two"`) as order approval, and passing raw `confirmation_id` UUIDs through LLM context risks fabrication or reuse.
- **Decision:** Strip `confirmation_id` from model-facing tool outputs and public traces, hide `place_order` unless a valid pending approval from a **previous turn** exists AND the latest raw user message passes deterministic `isExplicitApprovalMessage()`, and always inject the server-stored `confirmation_id`. Require explicit intent checks for `cancel_order` and `add_to_cart(mode="clear")`.
- **Consequences:** Structurally blocks same-turn checkout, auto-confirm bypasses, conditional-edit checkouts, and automatic round-2 high-value retries.

## ADR-032: Vercel AI SDK v7 (`ai@7.1.20`) + `@ai-sdk/google@4.0.149`

- **Status:** Accepted (Implemented in Phase 4A)
- **Context:** Workspace pins `zod@3.25.76` and Node `v22.16.0`.
- **Decision:** Install `ai@7.1.20` and `@ai-sdk/google@4.0.149` (both declare `zod: ^3.25.76 || ^4.1.8` and `node: >=22`), use `generateText` + `isStepCount(5)` + `jsonSchema()`, sanitize Gemini function declaration schemas (`$schema`, `additionalProperties`, nullable `anyOf`) without weakening MCP server Zod `.strict()` checks, and use `MockLanguageModelV4` for offline tests.
- **Consequences:** Zero new peer dependency warnings and zero free-tier token spend during routine tests.

## ADR-033: Gemini Thinking Level Configuration & Internal Token TTL Safety Margin

- **Status:** Accepted (Implemented in Phase 4A.1)
- **Context:** Default thinking on `gemini-3.6-flash` consumed `59` thoughts tokens on `"Reply with only: ok"` (`13.2s`) and caused a `60.9s` timeout in Phase 4A `agent:smoke`. Additionally, equal `60s` internal MCP token TTL and `60s` request timeout risked a tail-end expiration race.
- **Decision:** Configure `GEMINI_THINKING_LEVEL=minimal` via typed `providerOptions.google.thinkingConfig = { thinkingLevel, includeThoughts: false }` (never mixing `thinkingBudget` and `thinkingLevel`). Set internal MCP token TTL to `timeoutMs + 15_000` (`75s` default) while still revoking immediately inside `finally`.
- **Consequences:** Dropped live `reasoningTokens` to `0`, brought Scenario A from `60.9s TIMEOUT` to `25.15s completed` and Scenario B from `PROVIDER_ERROR` to `21.6s clarification_needed`, and eliminated tail-end token expiry races.

## ADR-034: Provider-Facing Tool Schema Compaction

- **Status:** Accepted (Implemented in Phase 4A.1)
- **Context:** MCP `tools/list` JSON Schemas totaled `8,605` bytes with duplicate `$ref` targets and verbose property descriptions repeated between `search_restaurants` and `get_menu`, causing Gemini HTTP `400` (`$ref` error) and excess input tokens.
- **Decision:** Dereference internal `$ref` pointers (cycle-safe), strip `$schema`/`additionalProperties`/`$defs`/`definitions`/nested `description` keys, and supply concise descriptions **only** in the Gemini-facing adapter (`mcp-client.ts`). Keep complete strict Zod schemas and descriptions untouched at the external `/mcp` boundary.
- **Consequences:** Reduced total tool schema payload from `8,605` → `4,338` bytes (`-49.6%`) with `bad: []` across all 7 tools while preserving full server-side validation.

## ADR-035: DB-Backed Turn Lease Locks (No Open PG Transaction During LLM Calls)

- **Status:** Accepted (Implemented in Phase 4B)
- **Context:** Simultaneous user messages or double-clicks can race pending approvals and duplicate persisted messages, yet holding a PostgreSQL `FOR UPDATE` transaction open across a 10–25s Gemini stream starves connection pools.
- **Decision:** Use an atomic `UPDATE conversations SET processing_lock_until = ..., processing_token = ... WHERE ... (processing_lock_until IS NULL OR processing_lock_until < now()) RETURNING id` lease alongside `UNIQUE (conversation_id, client_message_id)` idempotency. Commit messages and next FSM state in one short atomic transaction at turn end.
- **Consequences:** Safe concurrency across tabs/instances with zero long-held DB connections during inference.

## ADR-036: Deterministic Fast Paths for Unambiguous Actions (Still via MCP)

- **Status:** Accepted (Implemented in Phase 4B)
- **Context:** `gemini-3.6-flash` takes `~10–21s` per inference call; unambiguous approvals (`"haan confirm kar de"`), declines (`"nahi rehne de"`), cart checks, and last-order tracking need zero LLM reasoning.
- **Decision:** Dispatch unambiguous fast paths deterministically while still executing `place_order`, `view_cart`, and `track_order` through the authenticated `/mcp` endpoint. Keep ambiguous, conditional, or edit messages strictly out of checkout fast paths.
- **Consequences:** Sub-second checkout/tracking/decline responses with zero free-tier token spend and identical MCP safety enforcement.

## ADR-037: Shared `streamText()` Orchestrator & Transition-Scheduled Order SSE

- **Status:** Accepted (Implemented in Phase 4C)
- **Context:** `apps/web` needs real incremental streaming text, ordered tool traces, and live order progress without duplicating orchestration logic or tight DB polling loops.
- **Decision:** Power both `POST /api/agent/chat` and `POST /api/agent/chat/stream` with one `streamText()` orchestrator, emit structured `SseEventEnvelope` events with `15s` heartbeats, and schedule `GET /api/orders/:orderId/stream` wake-ups strictly around the next simulated transition timestamp (clamped `[1s, 15s]`, closed cleanly on terminal state or disconnect).
- **Consequences:** Zero drift between JSON and SSE chat, honest `ttfeMs`/`ttftMs` measurements, and low DB load during live tracking.

## ADR-038: Result-First Timeout Recovery (`recovered_with_results`)

- **Status:** Accepted (Implemented in Phase 5A)
- **Context:** In live Phase 4C testing, `gemini-3.6-flash` executed `search_restaurants` and streamed valid recommendations on step 1, then timed out at `60s` while generating the final text summary on step 2.
- **Decision:** Track `searchedThisTurn` in `agent-orchestrator.ts`. If a provider error or timeout occurs after verified recommendations exist (with no mutations), emit a deterministic grounded summary (`buildGroundedSearchFallback()`), persist `status: "recovered_with_results"` and `usage.fallbackUsed: true`, and emit `turnStatus`/`fallbackUsed` on the `response_completed` SSE event so cards stay interactive with `Add` buttons.
- **Consequences:** Users remain unblocked and can add verified dishes or review their cart even when step-2 LLM prose generation stalls.

## ADR-039: Local Dish-Family Artwork with Explicit Provenance

- **Status:** Accepted (Implemented in Phase 5A)
- **Context:** External stock food image CDNs break offline, violate reproducibility, or risk mismatched photography. During Phase 5A image generation, 3 photo briefs succeeded and remaining briefs hit HTTP 503 capacity limits.
- **Decision:** Ship 3 generated dish photos (`chaat.jpg`, `dessert.jpg`, `seafood.jpg`) plus 9 cohesive hand-authored editorial SVGs mapped deterministically to actual `data/raw/dishes.json` families, documented honestly in `apps/web/public/images/PROVENANCE.md`, with an `onError` fallback to `/images/fallback.svg`.
- **Consequences:** Zero broken external links, crisp offline rendering, and transparent asset provenance.
