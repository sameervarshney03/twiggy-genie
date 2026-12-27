# ARCHITECTURE.md — Twiggy Genie

> **Status note:** All phases through **Phase 6** (workspace, Neon Drizzle schema + migrations `0000`/`0001`/`0002`, auth/profiles/eval tokens, catalogue search/ETA/guardrails, cart/checkout/lifecycle, stateless Streamable HTTP MCP server at `/mcp`, hybrid deterministic + Gemini agent with `streamText()` SSE + daily quota cooldown, Next.js 15 frontend with same-origin `/api/[...path]` proxy, Playwright E2E, M6 40-intent evaluation harness, and live Vercel + Railway deployment) are **implemented and live**.

## Deployed Production URLs

- **Frontend (`apps/web` — Vercel):** `https://twiggy-genie-red-one.vercel.app`
- **Backend API (`apps/api` — Railway):** `https://twiggyapi-production-bdc9a223.up.railway.app`
- **Remote MCP Endpoint (Streamable HTTP):** `https://twiggyapi-production-bdc9a223.up.railway.app/mcp`
- **Evaluator Token Endpoint:** `https://twiggyapi-production-bdc9a223.up.railway.app/api/eval/token`

## Implemented System Architecture

```mermaid
flowchart LR
  User["User / Browser"] --> Web["apps/web (Next.js 15 on Vercel)"]
  Eval["Automated Evaluator / MCP Inspector"] --> EvalToken["POST /api/eval/token"]
  Eval --> MCP["/mcp (Streamable HTTP)"]
  Web -->|"/api/* same-origin proxy"| API["apps/api (Express 4 on Railway, 1 replica)"]
  subgraph Backend ["apps/api — Modular Monolith"]
    Auth["Better Auth + Hashed Opaque Eval Tokens"]
    Commerce["Commerce Services + M5 Guardrails"]
    MCP
    Agent["Hybrid Agent (Deterministic Fast Paths + Gemini)"]
    Sim["Order Lifecycle Simulator + SSE"]
  end
  API --> Auth
  API --> Commerce
  API --> Agent
  Agent -->|"Internal short-lived Bearer"| MCP
  MCP --> Commerce
  Commerce --> Sim
  Auth --> DB[("Neon PostgreSQL (packages/db / Drizzle ORM)")]
  Commerce --> DB
  Sim --> DB
```

## Modular Monolith Rationale

Co-locating the Commerce API, authentication, agent orchestration, SSE streaming, and Streamable HTTP `/mcp` endpoint inside `apps/api`:

- Eliminates microservice deployment overhead for a solo developer on a tight deadline.
- Guarantees **one single source of truth** for M5 guardrails and per-user authorization.
- Shares a single PostgreSQL connection pool and transactional boundary for order placement and confirmation consumption.
- Keeps frontend (`apps/web`) strictly decoupled from database access (`apps/web` never imports `@twiggy/db`).

## Implemented Database Schema (`packages/db`, Migrations `0000`–`0002`)

15 PostgreSQL tables managed via Drizzle ORM and reviewed SQL migrations (`0000_married_jack_murdock.sql`, `0001_low_electro.sql`, and `0002_late_drax.sql` — adding `conversations` and `conversation_messages`):

```mermaid
erDiagram
  user ||--o{ session : owns
  user ||--o{ account : links
  user ||--o| user_profiles : has
  user ||--o{ eval_tokens : owns
  user ||--o| carts : has
  user ||--o{ order_confirmations : receives
  user ||--o{ orders : places
  restaurants ||--|{ dishes : serves
  restaurants ||--o{ carts : scopes
  restaurants ||--o{ orders : fulfills
  carts ||--o{ cart_items : contains
  carts ||--o{ order_confirmations : snapshots
  dishes ||--o{ cart_items : referenced_by
  dishes ||--o{ order_items : snapshotted_from
  orders ||--o| order_confirmations : consumes
  orders ||--|{ order_items : contains
```

### Key Implemented Invariants (Database & Application Layers)

**Implemented at the database layer (Phase 1B):**

- **Auth compatibility:** `user`, `session`, `account`, `verification` follow Better Auth's core PostgreSQL schema (text PKs, cascade deletes, unique `user.email` and `session.token`).
- **Raw dataset IDs preserved verbatim:** `restaurants.id` (`R001`–`R120`), `dishes.id` (`D0001`–`D3000`).
- **Monetary unit:** exact integer INR (`price_inr`, `total_amount_inr`, `unit_price_inr_snapshot`, `default_budget_inr`) with nonnegative/positive CHECK constraints.
- **Spice-level exception:** `dishes.spice_level` allows `0..5` to preserve the 430 raw mild/sweet dishes verbatim, while `@twiggy/shared` keeps `spiceLevelSchema` (`1..5`) separate for user preferences/filters.
- **Token hashing:** `eval_tokens.token_hash` is UNIQUE; schema has no raw token column.
- **Single cart per user:** `carts.user_id` is UNIQUE; `cart_items` has UNIQUE `(cart_id, dish_id)` and `quantity >= 1`.
- **Confirmation uniqueness:** `orders.confirmation_id` is UNIQUE (one consumed confirmation cannot produce duplicate orders).
- **Status/timestamp consistency:** CHECK constraints enforce `consumed_at`, `invalidated_at`, and `cancelled_at` presence for respective terminal states, plus `expires_at > created_at`.
- **Coordinate integrity:** `user_profiles.lat`/`lng` are nullable (no invented eval coordinates), paired (`(lat IS NULL) = (lng IS NULL)`), and range-checked.
- **Immutable history:** `order_items` snapshots dish name, integer price, `veg_type`, `jain_friendly`, and `allergens`.
- **Connection pooling:** `DATABASE_URL` (pooled Neon endpoint) for app runtime/seeding/verification; `DIRECT_URL` (unpooled, `max: 1`) exclusively for migrations/DDL.

**Implemented application-layer guarantees (Phases 2–3):**

- Transactional `SELECT ... FOR UPDATE` on `carts` enforcing `dish.restaurant_id === cart.restaurant_id` and bumping `cart_version` on every edit.
- Atomic confirmation consumption verifying ownership, unexpired timestamp, `cart_version`, snapshot digest equality, >INR 2,000 high-value approval round, and profile-budget approval.
- Deterministic diet/allergen (including `fish` name check), closed-restaurant blocking, and prompt-injection framing.
- City-level fallback coordinates for ETA when `user_profiles.lat`/`lng` are null.

### Justified Indexes

- `restaurants`: `(city, is_open)`, `(cuisine)`, `(city, cuisine)` for discovery filters.
- `dishes`: `(restaurant_id)`, `(restaurant_id, veg_type, jain_friendly)`, `(veg_type, jain_friendly, price_inr)`, and `GIN (allergens)` for menu and dietary/allergen filtering.
- `eval_tokens`: `(user_id)` (`token_hash` covered by UNIQUE constraint).
- `orders`: `(user_id, created_at)` (`confirmation_id` covered by UNIQUE constraint).
- `order_confirmations`: `(user_id, status)`, `(cart_id, cart_version)`.
- `order_items`: `(order_id)`.
- `session`: `(user_id)`, `account`: `(user_id)`, `verification`: `(identifier)`.

### Migration & Seeding Strategy

- **Migrations:** Generated with `drizzle-kit generate` into `packages/db/drizzle/`, reviewed before execution, applied via `drizzle-orm/node-postgres/migrator` over `DIRECT_URL` (never `drizzle-kit push` for production).
- **Seeding:** `pnpm db:seed` validates the entire `data/raw/*.json` catalogue in memory before writes, then runs batched `ON CONFLICT (id) DO UPDATE` upserts inside one PostgreSQL transaction. `intents.json` is never ingested into commerce tables.

## Authentication Architecture (Implemented, Phase 2A)

Two credentials resolve to a single request-scoped identity (`req.auth = { userId, authType: "session" | "eval_token" }`):

1. **Better Auth email/password sessions** (`/api/auth/*`, mounted **before** `express.json()`) using HTTP-only session cookies for browser users.
2. **Opaque hashed bearer tokens** (`POST /api/eval/token`) using 32 CSPRNG bytes returned once (`{ token }`) and stored strictly as SHA-256 `token_hash` digests in `eval_tokens`.

```mermaid
sequenceDiagram
  participant User as Browser User
  participant Web as apps/web
  participant API as apps/api
  participant BA as Better Auth (/api/auth/*)
  participant DB as Neon PostgreSQL

  User->>Web: Sign up / Sign in (email + password)
  Web->>API: POST /api/auth/sign-in/email (Origin: WEB_ORIGIN)
  API->>BA: Verify origin, forward raw stream (pre express.json)
  BA->>DB: Verify salted password hash, insert session row
  BA-->>User: Set-Cookie (HttpOnly session token)
  User->>API: GET /api/profile (Cookie)
  API->>BA: getSession(fromNodeHeaders)
  BA->>DB: Validate active session
  API->>DB: SELECT explicit profile columns WHERE user_id = req.auth.userId
  API-->>User: { profile, isComplete, missingFields }
```

```mermaid
sequenceDiagram
  participant Eval as Evaluator / MCP Client
  participant API as apps/api
  participant DB as Neon PostgreSQL

  Eval->>API: POST /api/eval/token { diet, allergens, city, budget }
  API->>API: Zod strict validation + IP rate limit (120/min) + 32-byte CSPRNG token + SHA-256 hash
  API->>DB: BEGIN TX -> insert user (@eval.twiggy-genie.invalid, no password) -> insert user_profiles -> insert eval_tokens(token_hash) -> COMMIT
  API-->>Eval: 201 { token } (Cache-Control: no-store)
  Eval->>API: GET /api/profile (Authorization: Bearer <token>)
  API->>API: Hash bearer token -> lookup eval_tokens (check exists, not revoked, not expired)
  API-->>Eval: 200 isolated user profile (never falls back to cookie if bearer invalid)
```

### Production Cookie / Cross-Domain Notes

`SameSite=Lax` cookies work cleanly on `localhost` and same-site deployments (`app.example.com` + `api.example.com`). When deploying `apps/web` on Vercel and `apps/api` on Railway across unrelated domains (`*.vercel.app` ↔ `*.up.railway.app`), modern browsers block third-party cookies. Recommended production pattern:

1. Proxy `/api/*` through Next.js rewrites (or attach custom subdomains on the same registrable domain) so cookies remain **first-party** and `SameSite=Lax` + `Secure` stay strict.
2. Only switch `AUTH_COOKIE_SAME_SITE=none` as a documented fallback over HTTPS when same-site routing is unavailable.

## Commerce Search & Guardrail Pipeline (Implemented, Phase 2B)

1. **Auth & Onboarding Gate:** `requireAuth` resolves `req.auth`; `CatalogueService` loads profile and rejects incomplete onboarding (`400 PROFILE_INCOMPLETE`).
2. **Strict Query Validation:** Zod `.strict()` schemas validate filters, ranges (`minPrice <= maxPrice`, `minSpice <= maxSpice`), sorting, and pagination, rejecting unexpected bypass/ownership parameters.
3. **Single-JOIN SQL Pre-Filter (Zero N+1):** `restaurants INNER JOIN dishes` selects allowlisted columns only (**omitting `restaurants.description`**) scoped by `profile.city`, open status, cuisine, dietary `veg_type`, Jain flag, price, spice, rating, and case-insensitive substring search — with **no premature SQL `LIMIT`**.
4. **Deterministic ETA & Eligibility:** Cached per-city centroid (when profile coordinates are null) feeds Haversine distance (`R = 6371 km`, `20 km/h`, `ceil` travel minutes). `evaluateDishEligibility` checks availability, intersected diet, combined allergens (+ token-bounded name rules + unsupported-allergen uncertainty), exact integer INR budget (strict vs inclusive, quantity-multiplied, `>2000` confirmation flag), spice, and ETA.
5. **Same-Dish Matching & Ranking:** Restaurant search groups only individually eligible dishes by `restaurantId`, so a restaurant matches only when ≥1 single dish satisfies ALL constraints simultaneously. Results sort deterministically (`relevance`, `rating`, `price`, `eta`) with original ID as final tie-breaker, then paginate.
6. **Honest No-Match & Safe Alternatives:** When strict matches are empty, only non-safety filters (`query`, `cuisine`, `maxEtaMinutes`, `spiceRange`, `minRating`) relax while keeping `city`, `isOpen`, `diet`, `allergens`, and explicit price/total caps enforced.

## Cart, Confirmation, Checkout & Lifecycle (Implemented, Phase 2C)

### Cart to Checkout Sequence

```mermaid
sequenceDiagram
  participant Client as REST / MCP Client
  participant API as apps/api (Cart + Checkout Services)
  participant DB as PostgreSQL

  Client->>API: POST /api/cart/items { dishId, quantity, constraints }
  API->>DB: TX: lock profile -> upsert/lock cart -> check diet/allergens/open/city/cap -> bump cart_version -> invalidate PENDING previews
  API-->>Client: Authoritative CartDto (subtotal, total, maxPrep+travel ETA)
  Client->>API: POST /api/orders/preview
  API->>DB: TX: lock profile & cart -> revalidate all items -> compute canonical SHA-256 digest -> supersede old PENDING -> insert round=1 confirmation (5m TTL)
  API-->>Client: 200 { confirmation_id, round: 1, requiredNextAction }
  Client->>API: POST /api/orders { confirmation_id }
  API->>DB: TX: lock in global order -> verify expiry/version/digest/open/hard caps -> consume confirmation -> insert order + snapshots -> clear cart -> COMMIT
  API-->>Client: 201 OrderDto (status: PLACED)
```

### High-Value (>INR 2,000) / Default-Budget Two-Round Confirmation

```mermaid
sequenceDiagram
  participant Client as User / Agent
  participant API as apps/api
  participant DB as PostgreSQL

  Client->>API: POST /api/orders/preview (total = INR 2,058)
  API-->>Client: 200 { confirmation_id: R1, round: 1, requiredNextAction: HIGH_VALUE_AND_BUDGET_RECONFIRMATION_REQUIRED }
  Client->>API: POST /api/orders { confirmation_id: R1 }
  API->>DB: TX: invalidate R1 -> insert R2 (round: 2, parent_confirmation_id: R1) -> COMMIT (NO order created!)
  API-->>Client: 409 ADDITIONAL_CONFIRMATION_REQUIRED { challenge: { confirmation_id: R2, round: 2 } }
  Note over Client: Agent MUST collect fresh affirmative human turn
  Client->>API: POST /api/orders { confirmation_id: R2 }
  API->>DB: TX: verify R2 & snapshot -> consume R2 -> create 1 order -> clear cart -> COMMIT
  API-->>Client: 201 OrderDto (PLACED)
```

### Concurrent Checkout Protection

```mermaid
flowchart TD
  ReqA["Concurrent Request A (conf X)"] --> Lock["Acquire locks: user_profiles -> carts -> order_confirmations -> restaurants -> dishes"]
  ReqB["Concurrent Request B (conf X)"] --> Lock
  Lock --> Winner["Winner locks PENDING conf X, consumes X, inserts order (UNIQUE confirmation_id), bumps cart_version, commits"]
  Winner --> Loser["Loser acquires lock, observes CONSUMED status (or 23505 backstop), rolls back cleanly -> 409 CONFIRMATION_ALREADY_CONSUMED"]
```

### Order Lifecycle State Machine (Accelerated Demo Timings)

```mermaid
stateDiagram-v2
  [*] --> PLACED: 0s (Checkout TX committed)
  PLACED --> ACCEPTED: >= 15s (reconciled lazily)
  ACCEPTED --> PREPARING: >= 30s
  PREPARING --> OUT_FOR_DELIVERY: >= 60s
  OUT_FOR_DELIVERY --> DELIVERED: >= 90s
  PLACED --> CANCELLED: POST /cancel (permitted)
  ACCEPTED --> CANCELLED: POST /cancel (permitted)
  DELIVERED --> [*]
  CANCELLED --> [*]
```

_Trust boundary:_ Server enforces confirmation state, snapshot integrity, and separate round-2 challenges; actual affirmative human consent MUST be gathered by the Genie agent / external MCP client.

## Remote MCP Server Architecture (Implemented, Phase 3)

Stateless Streamable HTTP MCP server mounted at `POST /mcp` (`@modelcontextprotocol/sdk@1.32.3`). Every request authenticates strictly via `Authorization: Bearer <token>` (no cookie fallback), validates `Origin` (403 on untrusted browser origins; non-browser MCP clients allowed), spawns a fresh request-scoped `McpServer` + `StreamableHTTPServerTransport`, deletes `req.auth` before handing the request to the SDK transport, and closes both server & transport on `res.on("close")`.

```mermaid
sequenceDiagram
  participant Client as MCP Client / Inspector / Genie Agent
  participant Router as mcp-router.ts (/mcp)
  participant EvalAuth as evalTokenService (SHA-256)
  participant Server as Per-Request McpServer (8 exact tools)
  participant Svc as Existing Commerce Services
  participant DB as Neon PostgreSQL

  Client->>Router: POST /mcp (Authorization: Bearer <token>, JSON-RPC initialize / tools/list / tools/call)
  Router->>Router: Verify Origin allowlist (403 if untrusted browser Origin)
  Router->>EvalAuth: Hash bearer token & verify exists, not revoked, not expired (401 otherwise, NO cookie fallback)
  EvalAuth-->>Router: Request-scoped AuthIdentity { userId, authType: "eval_token" }
  Router->>Server: createTwiggyMcpServer({ auth, services }) + StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  Server->>Svc: Validate strict Zod inputSchema -> invoke shared service with bound userId
  Svc->>DB: User-scoped query / transaction / deterministic M5 guardrails
  DB-->>Svc: Result or conflict error
  Svc-->>Server: Allowlisted DTO or HttpError (or round-2 challenge)
  Server-->>Client: JSON-RPC response (content + validated structuredContent)
  Router->>Server: Close transport & server on res.close
```

### MCP Confirmation & Round-2 Challenge Transitions

```mermaid
stateDiagram-v2
  [*] --> CartReady: add_to_cart (persists active_constraints, bumps cartVersion)
  CartReady --> Round1Pending: preview_order (readOnlyHint=false, 5m TTL, invalidates prior PENDING)
  Round1Pending --> OrderCreated: place_order(R1) when <= INR 2000 & <= defaultBudget
  Round1Pending --> Round2Pending: place_order(R1) when > INR 2000 or > defaultBudget (returns ADDITIONAL_CONFIRMATION_REQUIRED, orderCreated=false, invalidates R1)
  Round2Pending --> OrderCreated: Human approves -> place_order(R2)
  Round1Pending --> Invalidated: Cart edited / expired / price changed
  Round2Pending --> Invalidated: Cart edited / expired / price changed
  OrderCreated --> [*]
```

Full tool schemas and setup instructions: [docs/MCP_CONTRACT.md](./docs/MCP_CONTRACT.md) and [docs/MCP_SETUP.md](./docs/MCP_SETUP.md).

## Hybrid Agent Architecture (Implemented & Audited)

`POST /api/agent/chat` and `POST /api/agent/chat/stream` run a **hybrid deterministic + Gemini agent** (`ai@7.1.20` + `@ai-sdk/google@4.0.149`, configurable `GEMINI_MODEL`, evaluated with `gemini-3.5-flash-lite` at `thinkingLevel: "minimal"`). **Both** deterministic fast paths and LLM tool calls execute commerce operations exclusively through the **same** remote `POST /mcp` endpoint used by external evaluators.

```mermaid
flowchart TD
  Msg["Authenticated User Message"] --> Lease["DB Turn Lease + Profile & Live view_cart"]
  Lease --> FP{"Deterministic Fast Path?"}
  FP -->|"APPROVE_PENDING / DECLINE_PENDING / PREVIEW_ORDER / VIEW_CART / TRACK_LAST_ORDER / Post-checkout duplicate guard"| MCP["Authenticated HTTP POST /mcp (8 tools)"]
  FP -->|"Vague prompt / Missing item pronoun"| Clarify["1 Grounded Clarifying Question (0 LLM)"]
  FP -->|"Safety conflict (e.g. prawn + shellfish allergy)"| Refuse["Truthful Refusal + Safe MCP Alternatives"]
  FP -->|"High-confidence search / Meal occasion w/ filters / Dish+Qty / Named restaurant"| Search["Structured MCP search_restaurants + get_menu (0 LLM)"]
  FP -->|"Unresolved subjective / complex / multi-constraint query"| Cooldown{"Daily Quota Cooldown Active?"}
  Cooldown -->|"Yes"| CooldownMsg["Truthful Temporary Unavailability"]
  Cooldown -->|"No"| LLM["Gemini streamText() (onError sanitized, single-step Result-First)"]
  LLM --> MCP
  Search --> MCP
  Refuse --> MCP
  MCP --> Guard["Deterministic Server-Side Guardrails + PostgreSQL TX"]
```

- **Why only 1/40 official evaluation cases required LLM generation:** `data/raw/intents.json` contains `40` entries built from `13` repeated templates. In the primary corrected run (`full-2026-12-27T06-09-31-911Z`, `f927323`, **`35/40 = 87.5%`**, `39/40` compliant, `0` violations, `49` tool calls / `1.225` avg, `6,252.425ms` avg / `4,664.5ms` median / `17,315ms` P95), `55/56` turns resolved deterministically (`27` `high_confidence_search`, `28` `deterministic_fast_path`); only Intent `#2` (`"get me a light jain lunch"`) hit `gemini-3.5-flash-lite` (`3,572ms`, `2,318` tokens) because subjective modifiers (`light`, `comforting`, `nutritious`, `high protein`) are intentionally excluded from `STRICT_HIGH_CONFIDENCE_CUISINE_MATCHERS`.
- **Confirmation ID mechanism:** Server-generated, expiring (`5 min`), single-use, user-bound, `cart_version`-bound, SHA-256 snapshot-digest-bound, stored only inside protected server-side `conversations` state and **stripped** from LLM tool outputs and public conversation DTOs. High-value (`>INR 2,000`) and default-budget overrides enforce a second confirmation round (`round: 2`, `orderCreated: false` on round 1).
- **Persistent state & sanitized logging:** PostgreSQL (`conversations` + `conversation_messages`) replaces in-memory conversation state with DB turn lease locks. `streamText({ onError })`, expanded Pino `REDACT_PATHS`, and `sanitizeErrorForLog()` prevent API keys, prompts, `requestBodyValues`, `responseBody`, and confirmation IDs from entering logs.
- **Process-local daily quota resilience:** `createProviderQuotaGuard()` trips cooldown only on confirmed daily `QUOTA_EXHAUSTED` (respecting `Retry-After` / `RetryInfo.retryDelay`), keeping all deterministic paths active while skipping pointless failing LLM calls.

## Deployment Topology (Live)

- **Frontend (`apps/web` — Vercel):** `https://twiggy-genie-red-one.vercel.app` (same-origin `/api/[...path]` Node.js Route Handler proxy → server-only `API_UPSTREAM_URL` for Incognito-safe first-party `HttpOnly; SameSite=Lax` cookies and unbuffered SSE).
- **Backend (`apps/api` — Railway, `1` replica):** `https://twiggyapi-production-bdc9a223.up.railway.app` (Express 4, `0.0.0.0:$PORT`, `TRUST_PROXY_HOPS=1`, auto-derived loopback `MCP_SERVER_URL=http://127.0.0.1:${PORT}/mcp`, remote `/mcp` endpoint).
- **Database:** Neon PostgreSQL (`DATABASE_URL` pooled runtime, `DIRECT_URL` manual migrations).

## Trade-offs & Remaining Limitations

| Decision                                   | Benefit                                                                | Trade-off / Limitation                                            |
| ------------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Single `apps/api` process (`1` replica)    | Shared guardrails, DB transactions, simple solo ops                    | In-memory internal MCP tokens & quota cooldown require 1 replica  |
| Hybrid deterministic + Gemini routing      | Sub-`5s` median, `$0.00` free-tier usage, zero drift on known patterns | Official repeated-template eval exercised Gemini only once (`#2`) |
| Same-origin Next.js `/api/[...path]` proxy | First-party cookies work across `vercel.app` ↔ `up.railway.app`        | Adds one hop; must respect serverless SSE duration limits         |
| Stateless MCP HTTP transport               | Clean client compatibility & crash resilience                          | Requires DB lookup per tool call                                  |
| Express 4 over Express 5                   | Proven `better-auth` & middleware compatibility                        | Async errors forwarded explicitly                                 |
| No Redis / Kafka / Vector DB               | Lower ops cost and failure surface                                     | Quota cooldown & internal tokens are process-local                |
| Integer INR columns                        | Zero floating-point rounding drift                                     | Assumes whole-rupee catalogue pricing                             |
