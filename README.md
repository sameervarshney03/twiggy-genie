# Twiggy Genie

AI-powered food ordering platform built for the AccioJob / India AI Open (Round 2) hackathon.

## Current Status — Phase 1A (Foundation Complete)

Only the **project foundation** is implemented right now:

- pnpm monorepo workspace (`@twiggy/shared`, `@twiggy/db`, `@twiggy/api`, `@twiggy/web`)
- Shared domain constants and Zod schemas (`packages/shared`)
- Minimal Express 4 API shell with `GET /health`, JSON 404, security headers, CORS, and redacting Pino logger (`apps/api`)
- Minimal Next.js 15 App Router + Tailwind CSS v4 development placeholder (`apps/web`)
- ESLint 9, Prettier, TypeScript strict mode, and initial Vitest tests
- Project memory, ADRs, walkthrough prep, and audit findings documentation

> **Not yet implemented:** Database connection/schema/seeding, authentication, eval token endpoint (`POST /api/eval/token`), Commerce API, MCP server (`/mcp`), Gemini agent, SSE streaming, Playwright E2E tests, and deployment.

## Prerequisites

- Node.js `>= 22.0.0` (verified on `v22.16.0`)
- pnpm `10.34.10` (`corepack enable` or global pnpm)
- Git `>= 2.x`

## Setup

```powershell
pnpm install
Copy-Item .env.example .env
```

_(Phase 1A builds and tests require no database or Gemini credentials.)_

## Developer Scripts

| Command             | Description                                                                     |
| ------------------- | ------------------------------------------------------------------------------- |
| `pnpm dev`          | Build shared/db packages, then start web (`:3000`) and api (`:4000`)            |
| `pnpm dev:web`      | Build `@twiggy/shared`, then start Next.js dev server on `:3000`                |
| `pnpm dev:api`      | Build internal packages, then start Express dev server (`tsx watch`) on `:4000` |
| `pnpm build`        | Build all workspace packages in topological order                               |
| `pnpm lint`         | Run ESLint across the workspace                                                 |
| `pnpm typecheck`    | Run TypeScript type checking across all packages                                |
| `pnpm test`         | Run Vitest unit and integration tests                                           |
| `pnpm format`       | Format files with Prettier                                                      |
| `pnpm format:check` | Verify Prettier formatting                                                      |

## Repository Structure

```text
twiggy-genie/
├── apps/
│   ├── api/            # @twiggy/api — Express 4 backend (REST, future auth, /mcp, SSE)
│   └── web/            # @twiggy/web — Next.js App Router frontend
├── packages/
│   ├── db/             # @twiggy/db — Drizzle / Neon PostgreSQL (stub in Phase 1A)
│   └── shared/         # @twiggy/shared — Domain constants & Zod schemas
├── data/raw/           # Gitignored official hackathon dataset (untouched)
├── docs/               # Walkthrough preparation and technical notes
├── evals/              # Planned reproducible evaluation harness (Phase 5)
├── tests/              # Planned Playwright E2E tests (Phase 5)
├── AGENTS.md           # Persistent contributor / AI agent instructions
├── PROJECT_CONTEXT.md  # Requirements, verified dataset findings, status
├── ARCHITECTURE.md     # Planned system architecture & Mermaid diagrams
├── DECISIONS.md        # Architecture decision records (ADRs)
├── BUILD_LOG.md        # Genuine chronological build & verification log
└── AI_USAGE.md         # AI assistance disclosure
```

## Feature Status Checklist

- [x] Phase 0 — Repository & dataset audit
- [x] Phase 1A — Workspace, tooling, shared schemas, API/Web shells, docs
- [ ] Phase 1B — Neon PostgreSQL, Drizzle schema, migrations, seeding
- [ ] Phase 2 — Better Auth, `POST /api/eval/token`, Commerce API & guardrails
- [ ] Phase 3 — Authenticated Streamable HTTP MCP server (`/mcp`, 8 exact tools)
- [ ] Phase 4 — Genie chat UI, Gemini via Vercel AI SDK, SSE tool traces
- [ ] Phase 5 — Reproducible evals (target: all 40 intents) & Playwright E2E
- [ ] Phase 6 — Polish, bonus targets, deployment

## Official Contract (Targets for Phases 2–3)

- `POST /api/eval/token` → creates an isolated user and returns `{ "token": "..." }`
- Remote MCP endpoint: `/mcp` (Streamable HTTP, per-user bearer auth)
- Exact tool names: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`

## Known Limitations

- Raw dataset (`data/raw/`) is intentionally gitignored and must be placed locally before Phase 1B seeding.
- Dataset caveats verified in Phase 0: `430` dishes have `spice_level: 0` (README states `1–5`), `93` `Fish Fry` dishes lack a `fish` allergen tag, `8` restaurant descriptions contain prompt injections, `"Spice House 7"` does not exist, and Pune has no `Paneer Biryani`. See [PROJECT_CONTEXT.md](./PROJECT_CONTEXT.md).

## AI Usage Summary

AI tools assisted with requirements review (ChatGPT) and Phase 0/1A audit & implementation (Antigravity). See [AI_USAGE.md](./AI_USAGE.md) for full details.
