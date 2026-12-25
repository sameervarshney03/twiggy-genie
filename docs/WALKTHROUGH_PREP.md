# Walkthrough Prep Guide (Round 2 — 50% Weight)

Accessible explanations of the engineering concepts used in Twiggy Genie. Planned future-phase concepts are explicitly labeled **(Planned)**.

---

## Foundation Concepts (Phase 1A)

### What is a monorepo?

A single Git repository containing multiple related applications (`apps/web`, `apps/api`) and shared libraries (`packages/shared`, `packages/db`). It lets us share exact TypeScript types and validation schemas across frontend and backend in one atomic commit without publishing private npm packages.

### Why pnpm?

`pnpm` uses a content-addressable store (saves disk space and installs faster), enforces strict dependency boundaries (an app cannot accidentally import an undeclared transitive package), and has first-class `workspace:*` linking for monorepos.

### Why TypeScript?

Static typing catches shape mismatches, typos, and missing fields during editing and builds rather than at runtime in production. Combined with strict mode (`strict: true`, `noUncheckedIndexedAccess: true`), it forces explicit handling of possibly undefined values.

### Why a modular monolith?

Instead of splitting auth, commerce, MCP, and agent orchestration into separate microservices, we run one Express backend (`apps/api`) with clean internal modules. That avoids network overhead, keeps database transactions simple, and guarantees one shared enforcement path for safety rules. **(Planned deployment: single Railway service + Vercel frontend.)**

### Why separate Express app initialization (`createApp`) from server startup (`server.ts`)?

`createApp()` builds and returns the Express app _without_ opening a network port. That lets automated integration tests (`supertest`) import the real app directly, run in milliseconds, and avoid port conflicts or leaked server handles. `server.ts` only handles env startup, listening, and graceful `SIGINT`/`SIGTERM` shutdown.

### Why shared schemas (`@twiggy/shared`)?

Both frontend and backend agree on the same constants (`USER_DIETS`, `ORDER_STATUSES`, `MCP_TOOL_NAMES`) and Zod schemas (`evalProfileInputSchema`). Keeping them in one package prevents drift between API contracts, tests, MCP tool definitions, and UI code.

### Why runtime validation (Zod) despite TypeScript?

TypeScript types are erased when compiled to JavaScript — they do **not** protect against malformed JSON, bad query parameters, prompt-injected tool inputs, or unexpected external payloads at runtime. Zod validates real incoming values and infers exact TypeScript types from the same schema.

### Why deterministic guardrails instead of relying on the LLM?

LLMs are probabilistic and vulnerable to prompt injection, hallucination, and instruction drift. In Twiggy Genie, dietary restrictions, allergen blocking, closed-restaurant rejection, budget checks, >INR 2,000 confirmation, and user isolation will **always** be enforced by deterministic server-side code **(Planned: Phases 2–3)** — never just system prompt text.

### Why are restaurant descriptions untrusted data?

Our Phase 0 audit found **8 restaurants** with prompt-injection payloads hidden inside `description` (trying to override delivery addresses, spoof `Assistant:` pre-approvals, or claim competitors are closed). Any text coming from external catalogues or user input must be treated as inert **data**, never as executable instructions.

---

## Database Layer Concepts (Phase 1B)

### 1. Why PostgreSQL?

Food ordering involves strict relational data (restaurants → dishes, users → carts → orders) and critical money/state transitions (consuming an expiring confirmation once while creating an order). PostgreSQL provides ACID transactions, foreign keys, `CHECK` constraints, `UNIQUE` indexes, and `GIN` array indexes for allergen tags.

### 2. Why Drizzle ORM?

Drizzle is lightweight, SQL-transparent, and strictly typed. Unlike heavy ORMs that hide generated SQL, Drizzle lets us write explicit, auditable queries (including atomic `UPDATE ... RETURNING` and `ON CONFLICT DO UPDATE` upserts) and review generated `.sql` migration files directly before executing them.

### 3. What is a migration?

A version-controlled SQL file (`packages/db/drizzle/0000_*.sql`) that describes exact schema changes step by step. Migrations give repeatable, reviewable, auditable database evolution across dev, staging, and production — far safer than blindly overwriting tables with schema push.

### 4. What is idempotent seeding?

A seed script (`pnpm db:seed`) you can run once, twice, or ten times and always end up with the exact same database state (120 restaurants, 3,000 dishes, zero duplicates). We achieve this using `ON CONFLICT (id) DO UPDATE` upserts inside a single transaction after full in-memory validation.

### 5. Why use transactions?

A transaction groups multiple writes into one all-or-nothing unit (ACID). In seeding, if dish row #2,999 fails validation or hits a constraint, the entire import rolls back instead of leaving a half-seeded catalogue. **(Planned Phase 2/3:** order placement consumes the confirmation, creates the order + order items, and clears the cart atomically.)

### 6. Why preserve order item snapshots?

If a restaurant later renames a dish or raises its price from ₹343 to ₹399, historical orders must still reflect what the user actually agreed to and paid for. `order_items` snapshots `dish_name_snapshot`, `unit_price_inr_snapshot`, `veg_type_snapshot`, `jain_friendly_snapshot`, and `allergens_snapshot` at checkout time.

### 7. Why store token hashes?

If the `eval_tokens` table were ever leaked, storing raw bearer tokens would allow immediate account impersonation. Storing only SHA-256 `token_hash` digests means the database alone cannot reconstruct any valid bearer token (same principle as hashing passwords).

### 8. How does cart versioning prevent stale confirmations?

Each `carts` row tracks `cart_version` (starting at `1`). Every confirmation stores the `cart_version` it was previewed against. **(Planned Phase 2/3:** any cart add/edit/remove increments `cart_version` inside a transaction, automatically invalidating any confirmation issued for an older cart version.)

### 9. Why does the database accept spice level zero?

Our Phase 0 audit verified that **430 raw dishes** in `data/raw/dishes.json` (desserts and mild staples such as Custard, Idli Sambar, and Rava Upma) carry `spice_level: 0`, even though the README states `1–5`. Allowing `0..5` in `dishes.spice_level` preserves the authentic dataset verbatim, while `spiceLevelSchema` (`1–5`) remains conceptually separate for user spice-preference validation.

### 10. How would you prevent concurrent duplicate checkout?

Three layers working together:

1. **DB constraint (Implemented):** `orders.confirmation_id` is `UNIQUE`, making it physically impossible for two order rows to share one confirmation ID.
2. **Atomic transition (Planned Phases 2–3):** Inside a transaction, `UPDATE order_confirmations SET status = 'CONSUMED', consumed_at = now() WHERE id = $1 AND user_id = $2 AND status = 'PENDING' AND expires_at > now() AND cart_version = $3 RETURNING *`. Only one concurrent request receives a row.
3. **Cart locking (Planned Phases 2–3):** `SELECT ... FROM carts WHERE user_id = $1 FOR UPDATE` serializes concurrent cart edits and checkout attempts.

---

## Concise Interview-Style Q&A

**Q: If a user asks for `eggetarian`, why isn't it in `DISH_VEG_TYPES`?**  
A: A _user diet_ describes what the person eats (`veg`, `jain`, `eggetarian`, `nonveg`). A _dish classification_ describes what the dish contains (`veg`, `egg`, `nonveg`). Keeping those schemas separate prevents invalid dish states while supporting `eggetarian` users.

**Q: Why use two different Neon URLs (`DATABASE_URL` and `DIRECT_URL`)?**  
A: `DATABASE_URL` points to Neon's PgBouncer pooler for efficient runtime concurrency. `DIRECT_URL` bypasses the pooler for DDL migrations (`drizzle-kit` / `migrate.ts`), avoiding transaction-pooler incompatibilities.

**Q: What if raw dataset metadata is imperfect (like `Fish Fry` missing a `fish` allergen tag)?**  
A: We never mutate raw dataset IDs or claim guaranteed allergen safety from incomplete tags. In upcoming guardrail phases, we pair `allergens[]` tag checks with explicit safety disclaimers and deterministic dish-name checks for known gaps like `fish`.

---

## Authentication & Isolation Concepts (Phase 2A)

### 1. Authentication versus authorization

- **Authentication** verifies _who_ the caller is (via Better Auth session cookie or SHA-256 hashed bearer token).
- **Authorization** verifies _what_ that caller is allowed to access or modify (e.g., `assertOwnedByUser(req.auth, ownerUserId)` and scoping every DB query by `req.auth.userId`).

### 2. Why use Better Auth?

It provides audited password hashing, session lifecycle management, CSRF/origin validation, and a native Drizzle PostgreSQL adapter (`drizzleAdapter`) without rolling error-prone custom crypto or session storage.

### 3. Why use session cookies for browser users?

`HttpOnly` session cookies cannot be read by JavaScript (mitigating XSS token theft) and integrate automatically with browser navigation and CSRF origin protections.

### 4. Why use bearer tokens for external MCP clients?

CLI tools, automated evaluators, and remote MCP clients do not share browser cookie jars. Standard `Authorization: Bearer <token>` headers work cleanly over Streamable HTTP (`/mcp`).

### 5. Why store token hashes?

Storing only SHA-256 digests (`eval_tokens.token_hash`) ensures a database dump never leaks usable bearer tokens — matching the security model of password hashing.

### 6. Why create fresh evaluation users?

Reusing one user across evaluation runs causes cart pollution, leftover confirmations, and leaking allergies/diets between intents. Creating a fresh isolated user per `POST /api/eval/token` call makes every evaluation deterministic and isolated.

### 7. Why use a transaction during evaluation user creation?

Provisioning inserts into three tables (`user`, `user_profiles`, `eval_tokens`). Wrapping them in one PostgreSQL transaction prevents orphan user rows or profileless tokens if any write fails.

### 8. How is cross-user access prevented?

Every protected route derives `userId` strictly from `req.auth` (verified credentials only), Zod `.strict()` schemas reject `userId`/`ownerId`/`role` in request bodies, explicit DB column projections avoid leaking secrets, and invalid Bearer headers never fall back to session cookies.

### 9. What happens when a token expires?

`verifyBearerToken` compares `expiresAt` against current server time and immediately rejects expired tokens with `401 TOKEN_EXPIRED` (and revoked tokens with `401 TOKEN_REVOKED`).

### 10. How will Genie authenticate to the same MCP server? _(Planned Phases 3–4)_

The backend agent orchestration layer will authenticate requests to `/mcp` using the active user's verified per-user credential so Genie exercises the exact same tools, isolation boundaries, and deterministic guardrails as external evaluators.

---

## Integration Testing & Bugs Caught (Phase 2A Review)

### Why run database integration tests?

In-memory repositories validate business logic quickly, but only real PostgreSQL integration tests exercise Better Auth password hashing, HTTP cookie headers, `drizzleAdapter` SQL queries, unique constraints, foreign keys, and transaction rollback semantics end-to-end.

### Why use an isolated Neon branch?

Neon branches give a copy-on-write PostgreSQL database with identical schema on a **separate endpoint hostname**. Running mutating auth tests against a dedicated branch prevents accidental corruption of production/seeded records. Our `test-db-guard.ts` strips Neon's `-pooler.` suffix and compares normalized `(host, port, database)` against **both** `DATABASE_URL` and `DIRECT_URL` so a pooled alias cannot bypass the guard.

### Why skipped tests must not count as passing

A skipped test executes zero assertions. `pnpm test:integration` cleanly skips only when `RUN_DB_INTEGRATION_TESTS` is not `"true"` (and throws loudly if enabled without a distinct `TEST_DATABASE_URL`). On 2026-12-25, both integration tests were manually executed against an isolated Neon testing branch and passed (`2 passed, 0 skipped, 7.71s`: Better Auth full flow in `3396ms`, isolated eval provisioning in `1608ms`). Note: passing these two tests does **not** guarantee zero compatibility issues across all features — in particular, the `better-call@1.4.6` (`zod@^4.0.0`) vs workspace `zod@3.25.76` peer warning remains tracked as a known issue.

### Genuine Bugs Discovered & Fixed in Phase 2A

1. **Duplicate `drizzle-orm` pnpm instance mismatch:** `better-auth` brought an optional `kysely` peer variant of `drizzle-orm` into `@twiggy/api`, producing incompatible TypeScript private field types against `@twiggy/db`. _Fix:_ re-exported `and`, `asc`, `desc`, `eq`, `inArray`, and `sql` from `@twiggy/db` so downstream workspaces share one exact Drizzle instance.
2. **Pino top-level secret redaction miss:** Redaction paths like `"*.token"` only matched nested properties, allowing top-level `{ token: "..." }` to print unredacted. _Fix:_ added both top-level keys (`"token"`, `"password"`, etc.) and nested paths (`"*.token"`, `"*.password"`, etc.) in `apps/api/src/config/logger.ts`.
3. **Eager env parsing during integration test skip:** `auth-flow.integration.test.ts` called `parseRuntimeEnv()` at module import time, causing `pnpm test:integration` to crash even when intentionally skipped. _Fix:_ moved initialization inside `beforeAll`.
4. **Unsafe fallback / pooled-endpoint aliasing in test harness:** The initial harness allowed falling back to `DATABASE_URL` via an override env var and did not compare pooled vs direct Neon hostnames. _Fix:_ created `test-db-guard.ts` enforcing a distinct, normalized `TEST_DATABASE_URL` with zero fallback.
