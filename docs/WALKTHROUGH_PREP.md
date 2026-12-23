# Walkthrough Prep Guide (Round 2 — 50% Weight)

Accessible explanations of the engineering concepts used in Twiggy Genie. Planned future-phase concepts are explicitly labeled **(Planned)**.

---

### What is a monorepo?

A single Git repository containing multiple related applications (`apps/web`, `apps/api`) and shared libraries (`packages/shared`, `packages/db`). It lets us share exact TypeScript types and validation schemas across frontend and backend in one atomic commit without publishing private npm packages.

### Why pnpm?

`pnpm` uses a content-addressable store (saves disk space and installs faster), enforces strict dependency boundaries (an app cannot accidentally import an undeclared transitive package), and has first-class `workspace:*` linking for monorepos.

### Why TypeScript?

Static typing catches shape mismatches, typos, and missing fields during editing and builds rather than at runtime in production. Combined with strict mode (`strict: true`, `noUncheckedIndexedAccess: true`), it forces explicit handling of possibly undefined values.

### Why a modular monolith?

Instead of splitting auth, commerce, MCP, and agent orchestration into separate microservices, we run one Express backend (`apps/api`) with clean internal modules. That avoids network overhead, keeps database transactions simple, and guarantees one shared enforcement path for safety rules. **(Planned deployment: single Railway service + Vercel frontend.)**

### Why PostgreSQL?

Food ordering involves strict relational data (restaurants → dishes, users → carts → orders) and critical money/state transitions (consuming an expiring confirmation token once while creating an order). PostgreSQL gives us ACID transactions, foreign keys, and reliable constraints. **(Planned: Neon PostgreSQL + Drizzle ORM in Phase 1B.)**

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

## Concise Interview-Style Q&A

**Q: If a user asks for `eggetarian`, why isn't it in `DISH_VEG_TYPES`?**  
A: A _user diet_ describes what the person eats (`veg`, `jain`, `eggetarian`, `nonveg`). A _dish classification_ describes what the dish contains (`veg`, `egg`, `nonveg`). Keeping those schemas separate prevents invalid dish states while supporting `eggetarian` users (who can eat `veg` and `egg` dishes).

**Q: How do you prevent double-charging or confirmation bypass? (Planned)**  
A: `preview_order` generates a server-side expiring, single-use confirmation ID tied to `user_id`, `cart_version`, and total. Any cart edit bumps `cart_version`, invalidating old IDs. `place_order` atomically marks the confirmation consumed inside a PostgreSQL transaction before creating the order.

**Q: Why keep `/mcp` inside `apps/api` instead of a separate repo?**  
A: So external evaluators and the Genie web app call the exact same authenticated Streamable HTTP endpoint backed by the exact same commerce services and guardrails — zero duplicated logic.

**Q: What if raw dataset metadata is imperfect (like `Fish Fry` missing a `fish` allergen tag)?**  
A: We never mutate raw dataset IDs or lie about guaranteed allergen safety. In upcoming guardrail phases, we pair `allergens[]` tag checks with explicit safety disclaimers and deterministic dish-name checks for known gaps like `fish`.
