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

- **Status:** Accepted (Phase 1A)
- **Context:** Specification defines spice levels `1–5`, while Phase 0 discovered `430` raw dishes in `data/raw/dishes.json` have `spice_level: 0`.
- **Decision:** Export `spiceLevelSchema` (`1–5`) for canonical/user filter validation and `datasetDishSpiceLevelSchema` (`0–5`) strictly for raw dataset ingestion in Phase 1B.
- **Consequences:** Honors the contract while preventing silent loss or rejection of mild/sweet dishes during seeding.
