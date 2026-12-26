# Deployment Guide — Twiggy Genie

Production configuration guide for deploying Twiggy Genie as a two-service modular monolith (**Next.js frontend on Vercel** + **Express 4 API / remote MCP server on Railway or any Node.js `>= 22` host**) backed by **Neon PostgreSQL**.

> **Current Primary Database Migration Status (verified read-only):**
> All **3** Drizzle migrations (`0000_married_jack_murdock.sql`, `0001_low_electro.sql`, and **`0002_late_drax.sql`**) are **already applied** on the primary Neon database (`15` public tables verified: `account`, `cart_items`, `carts`, `conversation_messages`, `conversations`, `dishes`, `eval_tokens`, `order_confirmations`, `order_items`, `orders`, `restaurants`, `session`, `user`, `user_profiles`, `verification`). Do **not** re-run destructive resets or regenerate already-applied migrations.

---

## 1. Architecture Overview

| Component                | Host                                 | Entrypoint / Endpoint                           |
| ------------------------ | ------------------------------------ | ----------------------------------------------- |
| Frontend (`@twiggy/web`) | Vercel                               | Next.js 15 App Router                           |
| Backend (`@twiggy/api`)  | Railway (or Render / Fly.io Node 22) | Express 4 REST + Better Auth + `/mcp` + SSE     |
| Database (`@twiggy/db`)  | Neon PostgreSQL                      | Pooled (`DATABASE_URL`) + Direct (`DIRECT_URL`) |

---

## 2. Backend Hosting (`apps/api` — Railway)

### Build & Start Commands (from repo root)

- **Install:** `pnpm install --frozen-lockfile`
- **Build:** `pnpm --filter @twiggy/shared build && pnpm --filter @twiggy/db build && pnpm --filter @twiggy/api build`
- **Start:** `pnpm --filter @twiggy/api start` (runs `node dist/server.js`, binds `process.env.PORT`)
- **Health check:** `GET /health` → `200 { "status": "ok", "service": "twiggy-api" }`

### Required Environment Variables

| Variable                       | Example / Requirement                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                     | `production`                                                                                           |
| `PORT`                         | Provided by host (defaults to `4000`)                                                                  |
| `DATABASE_URL`                 | Neon pooled connection string (`?sslmode=verify-full` recommended)                                     |
| `DIRECT_URL`                   | Neon direct/unpooled connection string (used for migrations only)                                      |
| `BETTER_AUTH_SECRET`           | Random secret `>= 32` characters (`openssl rand -hex 32`)                                              |
| `BETTER_AUTH_URL`              | Public HTTPS URL of the backend (e.g. `https://api.example.com`)                                       |
| `WEB_ORIGIN`                   | Exact public HTTPS origin of the frontend (e.g. `https://app.example.com`) — **no trailing slash**     |
| `AUTH_COOKIE_SAME_SITE`        | `lax` (recommended with same-site subdomain or proxy)                                                  |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Server-side Gemini API key (never expose to frontend)                                                  |
| `GEMINI_MODEL`                 | Explicit model ID (e.g. `gemini-3.6-flash`; note `env.ts` fallback is `gemini-2.5-flash`)              |
| `GEMINI_THINKING_LEVEL`        | `minimal`                                                                                              |
| `MCP_SERVER_URL`               | Self-loop URL to backend `/mcp` (e.g. `http://127.0.0.1:${PORT}/mcp` or `https://api.example.com/mcp`) |
| `LOG_LEVEL`                    | `info`                                                                                                 |

_(Optional tunables: `EVAL_TOKEN_TTL_SECONDS`, `EVAL_TOKEN_RATE_LIMIT_PER_MIN`, `AGENT_MAX_STEPS`, `AGENT_MAX_TOOL_CALLS`, `AGENT_MAX_OUTPUT_TOKENS`, `AGENT_TIMEOUT_MS`, `AGENT_RATE_LIMIT_PER_MIN`, `DELIVERY_SPEED_KMPH`, `CONFIRMATION_TTL_SECONDS`.)_

### Internal MCP Credential Scaling Note

`internal-mcp-auth.ts` stores short-lived SHA-256 hashed internal MCP tokens in memory (revoked in `finally` at turn end). This works safely on a **single backend instance**. If you horizontally scale `apps/api` to multiple replicas behind a load balancer, either pin `MCP_SERVER_URL` to `http://127.0.0.1:${PORT}/mcp` (recommended — loops back to the same process with zero extra network hop!) or move internal tokens to shared storage.

---

## 3. Frontend Hosting (`apps/web` — Vercel)

### Project Settings

- **Root Directory:** `apps/web` (or repo root with pnpm filter)
- **Install Command:** `pnpm install --frozen-lockfile`
- **Build Command:** `pnpm --filter @twiggy/shared build && pnpm --filter @twiggy/web build`
- **Framework Preset:** Next.js

### Required Environment Variables

| Variable              | Value                                                                           |
| --------------------- | ------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_API_URL` | Public HTTPS URL of the API (or same-site proxy origin) — **no trailing slash** |

> Never configure `DATABASE_URL`, `DIRECT_URL`, `BETTER_AUTH_SECRET`, or `GOOGLE_GENERATIVE_AI_API_KEY` on Vercel.

---

## 4. Cookies, CORS & Same-Site Strategy (Critical!)

Better Auth uses `HttpOnly; Secure; SameSite=Lax` cookies (`credentials: "include"`). Across unrelated domains (`*.vercel.app` ↔ `*.up.railway.app`), modern browsers treat cookies as third-party and block them.

**Recommended Option A — Custom Subdomains on One Domain (Best for SSE + Cookies):**

- Frontend: `https://twiggy.yourdomain.com`
- Backend: `https://api.twiggy.yourdomain.com`
- Set `WEB_ORIGIN=https://twiggy.yourdomain.com`, `BETTER_AUTH_URL=https://api.twiggy.yourdomain.com`, `NEXT_PUBLIC_API_URL=https://api.twiggy.yourdomain.com`, and `AUTH_COOKIE_SAME_SITE=lax`.

**Option B — Vercel Rewrite Proxy (if no custom domain):**

- Add a rewrite in `apps/web/next.config.ts` forwarding `/api/:path*` to `https://<backend-host>/api/:path*`.
- **Caveat:** Standard serverless proxy timeouts can clip long-running SSE streams (`POST /api/agent/chat/stream`, `GET /api/orders/:orderId/stream`). Verify streaming flush behavior before using a proxy in production.

**Option C — Cross-Site Fallback (least strict):**

- Only if Options A and B are unavailable: set `AUTH_COOKIE_SAME_SITE=none` (requires HTTPS; `secure: true` is automatically enabled when `NODE_ENV=production`).

---

## 5. SSE Streaming Proxy Compatibility

The backend already sets:

- `Content-Type: text/event-stream; charset=utf-8`
- `Cache-Control: no-cache, no-transform`
- `Connection: keep-alive`
- `X-Accel-Buffering: no`
- Periodic `: heartbeat\n\n` every `15s`

Ensure any reverse proxy/CDN in front of `apps/api`:

1. Disables response buffering for `/api/agent/chat/stream` and `/api/orders/*/stream`.
2. Sets read/idle timeout `>= 90s` (above `AGENT_TIMEOUT_MS` default `60s`).
3. Preserves `Authorization` header on `POST /mcp` and `POST /api/eval/token`.

---

## 6. Hackathon Evaluator Contract Verification

After deploying, verify these immutable endpoints:

1. `GET <API>/health` → `200`
2. `POST <API>/api/eval/token` with `{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }` → `201 { "token": "..." }`
3. `POST <API>/mcp` with `Authorization: Bearer <token>` and JSON-RPC `tools/list` → returns exact 8 tool names: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
