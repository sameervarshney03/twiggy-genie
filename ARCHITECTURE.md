# ARCHITECTURE.md — Twiggy Genie

> **Status note:** Only the **Phase 1A workspace skeleton, `@twiggy/shared` schemas, minimal `apps/api` (`GET /health`), and placeholder `apps/web`** are currently implemented. Database, auth, commerce endpoints, MCP server, Gemini agent, SSE streaming, and deployments shown below represent the **planned architecture**.

## System Architecture (Planned)

```mermaid
flowchart LR
  User["User / Browser"] --> Web["apps/web (Next.js App Router on Vercel)"]
  Eval["Automated Evaluator / MCP Client"] --> EvalToken["POST /api/eval/token"]
  Eval --> MCP["/mcp (Streamable HTTP)"]
  Web -->|"REST / Auth / SSE"| API["apps/api (Express.js on Railway)"]
  Web -->|"Agent Tool Calls (same MCP tools)"| MCP
  subgraph Backend ["apps/api — Modular Monolith"]
    Auth["Better Auth + Hashed Opaque Eval Tokens"]
    Commerce["Commerce Services + M5 Guardrails"]
    MCP
    Agent["Gemini Agent (Vercel AI SDK)"]
    Sim["Order Lifecycle Simulator + SSE"]
  end
  API --> Auth
  API --> Commerce
  API --> Agent
  Agent --> MCP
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

## Planned Database Relationships (`packages/db`, Phase 1B)

```mermaid
erDiagram
  users ||--o| user_profiles : has
  users ||--o{ eval_tokens : owns
  users ||--o| carts : has
  users ||--o{ orders : places
  users ||--o{ order_confirmations : receives
  restaurants ||--|{ dishes : serves
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : referenced_by
  orders ||--|{ order_items : contains
  dishes ||--o{ order_items : snapshotted_from
  orders ||--o| order_confirmations : consumes
```

Key invariants:

- Preserve raw string IDs (`restaurants.id = R001..R120`, `dishes.id = D0001..D3000`).
- Hash opaque eval bearer tokens (`SHA-256`) before storing; never persist raw bearer tokens.
- Track `cart_version` integer on `carts` so any cart mutation invalidates pending confirmations.
- Snapshot dish name/price/allergens into `order_items` so historical orders are immutable.

## Planned MCP Request Flow (`POST /mcp`, Phase 3)

```mermaid
sequenceDiagram
  participant Client as MCP Client / Genie Agent
  participant Auth as Bearer Token Resolver
  participant MCP as Streamable HTTP /mcp
  participant Svc as Commerce + Guardrail Service
  participant DB as PostgreSQL

  Client->>MCP: POST /mcp (Authorization: Bearer <token>, JSON-RPC)
  MCP->>Auth: Verify session or hashed opaque eval token
  Auth->>DB: Load isolated user + dietary profile
  Auth-->>MCP: Authenticated context (userId, profile)
  MCP->>Svc: Validate tool input schema (Zod) & execute
  Svc->>DB: User-scoped query / deterministic guardrail check
  DB-->>Svc: Result or constraint violation
  Svc-->>MCP: Structured output (never trusts restaurant text)
  MCP-->>Client: JSON-RPC tool response
```

## Planned Confirmation Sequence (Phase 3)

```mermaid
sequenceDiagram
  participant Client as Agent / MCP Client
  participant API as apps/api
  participant DB as PostgreSQL

  Client->>API: preview_order()
  API->>DB: Verify open restaurant, diet, allergens, cart_version
  API->>DB: Create expiring single-use confirmation_id (user + cart_version + total)
  alt Total > INR 2000
    API-->>Client: confirmation_id + requires_high_value_confirmation: true
    Client->>API: Explicit user approval -> second confirmation round
  else Total <= INR 2000
    API-->>Client: confirmation_id + summary
  end
  Client->>API: place_order(confirmation_id)
  API->>DB: BEGIN TX -> atomically consume unexpired confirmation matching user & cart_version -> insert order -> clear cart -> COMMIT
  API-->>Client: Order receipt (PLACED)
```

## Planned Agent Architecture (Phase 4)

- Uses **Gemini** via the **Vercel AI SDK** on the backend/server side.
- Connects to `/mcp` using the **official MCP TypeScript SDK** (same 8 tools and auth boundary as external evaluators).
- Frames restaurant descriptions explicitly as **untrusted data**.
- Streams text responses and tool-call traces to `apps/web` over **Server-Sent Events (SSE)**.
- Never holds direct DB credentials in the browser or bypasses `preview_order` → `place_order`.

## Deployment Topology (Planned)

- **Frontend (`apps/web`):** Vercel (`NEXT_PUBLIC_API_URL` points to backend HTTPS origin).
- **Backend (`apps/api`):** Railway (single Express process exposing REST, Better Auth, `POST /api/eval/token`, `/mcp`, and SSE).
- **Database:** Neon PostgreSQL (`DATABASE_URL` pooled for runtime, `DIRECT_URL` for migrations).

## Trade-offs

| Decision                               | Benefit                                                        | Trade-off                                                        |
| -------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------- |
| Single `apps/api` process              | Shared guardrails, transactions, fast solo velocity            | API + MCP + SSE scale together                                   |
| Stateless MCP HTTP transport (planned) | Clean client compatibility & crash resilience                  | Requires DB lookup per tool call (acceptable at hackathon scale) |
| Express 4 over Express 5               | Proven compatibility with `better-auth` & middleware ecosystem | Async errors must be forwarded explicitly                        |
| No Redis / Kafka / Vector DB           | Lower ops cost and failure surface                             | Order simulation computed via DB timestamps + in-process SSE     |
