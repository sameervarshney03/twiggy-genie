# Deployment Guide — Twiggy Genie

Production configuration guide for deploying Twiggy Genie as a two-service modular monolith (**Next.js 15 frontend on Vercel** + **Express 4 API / remote MCP server on Railway**) backed by **Neon PostgreSQL**.

## Live Production URLs

| Service                               | Production URL                                                        |
| ------------------------------------- | --------------------------------------------------------------------- |
| Frontend (`@twiggy/web` — Vercel)     | `https://twiggy-genie-red-one.vercel.app`                             |
| Backend API (`@twiggy/api` — Railway) | `https://twiggyapi-production-bdc9a223.up.railway.app`                |
| Remote MCP Endpoint (Streamable HTTP) | `https://twiggyapi-production-bdc9a223.up.railway.app/mcp`            |
| Evaluator Token Endpoint              | `https://twiggyapi-production-bdc9a223.up.railway.app/api/eval/token` |

> **Current Primary Database Migration Status (verified read-only):**
> All **3** Drizzle migrations (`0000_married_jack_murdock.sql`, `0001_low_electro.sql`, and **`0002_late_drax.sql`**) are **already applied** on the primary Neon database (`15` public tables verified: `account`, `cart_items`, `carts`, `conversation_messages`, `conversations`, `dishes`, `eval_tokens`, `order_confirmations`, `order_items`, `orders`, `restaurants`, `session`, `user`, `user_profiles`, `verification`). Do **not** run destructive resets, re-seed production unnecessarily, or regenerate already-applied migrations.

---

## 1. Architecture Overview

| Component                | Host                                | Entrypoint / Endpoint                              |
| ------------------------ | ----------------------------------- | -------------------------------------------------- |
| Frontend (`@twiggy/web`) | Vercel                              | Next.js 15 App Router + same-origin `/api/*` proxy |
| Backend (`@twiggy/api`)  | Railway (Node `>= 22`, `1` replica) | Express 4 REST + Better Auth + `/mcp` + SSE        |
| Database (`@twiggy/db`)  | Neon PostgreSQL                     | Pooled (`DATABASE_URL`) + Direct (`DIRECT_URL`)    |

- **Browser traffic:** `https://twiggy-genie-red-one.vercel.app` → same-origin `/api/*` Route Handler (`apps/web/src/app/api/[...path]/route.ts`) → server-only `API_UPSTREAM_URL` on Railway.
- **External MCP / evaluator traffic:** Hits Railway directly at `POST https://twiggyapi-production-bdc9a223.up.railway.app/api/eval/token` and `POST https://twiggyapi-production-bdc9a223.up.railway.app/mcp` with `Authorization: Bearer <token>`. The Next.js proxy intentionally blocks `/api/mcp`.

---

## 2. Backend Hosting (`apps/api` — Railway)

### Build & Start Configuration (from repo root)

- **Root Directory:** `/` (repo root — required so workspace packages resolve)
- **Install:** `pnpm install --frozen-lockfile`
- **Build:** `pnpm --filter @twiggy/shared build && pnpm --filter @twiggy/db build && pnpm --filter @twiggy/api build`
- **Start:** `pnpm --filter @twiggy/api start` (runs `node dist/server.js`, binds `0.0.0.0` on `process.env.PORT`)
- **Health check:** `GET /health` → `200 { "status": "ok", "service": "twiggy-api" }`
- **Replicas:** **`1`** (required because `internal-mcp-auth.ts` and the daily Gemini quota cooldown are process-local in memory)

### Environment Variables (Railway)

| Variable                       | Example / Placeholder                                                                  | Notes                                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                     | `production`                                                                           | Enables secure cookies & defaults `TRUST_PROXY_HOPS=1`                                                                   |
| `DATABASE_URL`                 | `postgresql://<user>:<pass>@<host>-pooler.<region>.aws.neon.tech/<db>?sslmode=require` | Neon pooled runtime URL                                                                                                  |
| `DIRECT_URL`                   | `postgresql://<user>:<pass>@<host>.<region>.aws.neon.tech/<db>?sslmode=require`        | Neon direct/unpooled URL (manual migrations only)                                                                        |
| `BETTER_AUTH_SECRET`           | `<random-hex-min-32-chars>`                                                            | Generate with `openssl rand -hex 32`                                                                                     |
| `BETTER_AUTH_URL`              | `https://twiggyapi-production-bdc9a223.up.railway.app`                                 | Public HTTPS URL of Railway API (no trailing slash)                                                                      |
| `WEB_ORIGIN`                   | `https://twiggy-genie-red-one.vercel.app`                                              | Exact public HTTPS origin of Vercel app (no trailing slash)                                                              |
| `AUTH_COOKIE_SAME_SITE`        | `lax`                                                                                  | Safe & Incognito-compatible with the same-origin Next.js proxy                                                           |
| `GOOGLE_GENERATIVE_AI_API_KEY` | `<your-gemini-api-key>`                                                                | Server-side only                                                                                                         |
| `GEMINI_MODEL`                 | `gemini-3.5-flash-lite`                                                                | Verified in final 40-intent eval (`gemini-3.6-flash` hit free-tier daily quota; `env.ts` fallback is `gemini-2.5-flash`) |
| `GEMINI_THINKING_LEVEL`        | `minimal`                                                                              | Avoids excess thinking latency/tokens                                                                                    |
| `TRUST_PROXY_HOPS`             | `1`                                                                                    | Optional override (defaults to `1` in `production`, `0` in dev/test; never set blindly to `true`)                        |
| `MCP_SERVER_URL`               | _(omit)_                                                                               | Omit to auto-derive `http://127.0.0.1:<PORT>/mcp` from runtime `PORT`. Literal `${PORT}` is rejected!                    |
| `LOG_LEVEL`                    | `info`                                                                                 | Structured Pino logs with redacted secrets, prompts, `requestBodyValues`, `responseBody`, and auth/cookies               |

_(Do **not** set `PORT` manually on Railway — Railway injects it at runtime.)_

---

## 3. Frontend Hosting (`apps/web` — Vercel)

### Project Settings

- **Root Directory:** `apps/web`
- **Framework Preset:** Next.js
- **Install Command:** `pnpm install --frozen-lockfile` (run from repo root if Vercel monorepo auto-detection is enabled)
- **Build Command:** `pnpm --filter @twiggy/shared build && pnpm --filter @twiggy/web build`

### Environment Variables (Vercel)

| Variable           | Example / Placeholder                                  | Notes                                                                                              |
| ------------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `API_UPSTREAM_URL` | `https://twiggyapi-production-bdc9a223.up.railway.app` | **Server-only** upstream URL read by `apps/web/src/app/api/[...path]/route.ts` (no trailing slash) |
| `WEB_ORIGIN`       | `https://twiggy-genie-red-one.vercel.app`              | Optional explicit CSRF origin allowlist for state-changing proxied requests                        |

> **Leave `NEXT_PUBLIC_API_URL` UNSET on Vercel** so the browser uses same-origin `/api/*` requests through the Next.js Route Handler proxy.
> Never configure `DATABASE_URL`, `DIRECT_URL`, `BETTER_AUTH_SECRET`, or `GOOGLE_GENERATIVE_AI_API_KEY` on Vercel.

---

## 4. Cookies, CORS & Same-Origin Proxy Strategy

Across unrelated public suffixes (`*.vercel.app` ↔ `*.up.railway.app`), modern browsers (especially Incognito) block third-party cookies. Twiggy Genie solves this cleanly with a **hardened same-origin Next.js Route Handler proxy** (`apps/web/src/app/api/[...path]/route.ts`):

- **Allowlisted prefixes only:** `auth`, `profile`, `restaurants`, `dishes`, `cart`, `orders`, `conversations`, `agent`, `eval` (blocks `/api/mcp` and arbitrary URLs — no open proxy).
- **CSRF / Origin preservation:** Validates `Origin` on state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) against the frontend host or `WEB_ORIGIN`, and forwards the validated `Origin` to Railway so Better Auth's `trustedOrigins` and Express CORS remain enforced.
- **Cookie preservation:** Forwards `Cookie` upstream and returns each `Set-Cookie` header individually via `headers.getSetCookie()`, storing host-only `HttpOnly; Secure; SameSite=Lax` cookies on the Vercel origin.
- **SSE streaming:** Uses `runtime = "nodejs"` + `dynamic = "force-dynamic"`, streams `upstreamRes.body` directly without buffering or caching, and sets `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, and `X-Accel-Buffering: no`.
- **Fail-closed:** In `production`, missing/invalid `API_UPSTREAM_URL` returns `503` without leaking internal details.

> **Verification status:** Same-origin proxy behavior, cookie forwarding, Origin validation, allowlist blocking, and SSE pass-through are verified locally via automated unit tests (`tests/proxy/same-origin-proxy.test.ts`). **Production Incognito login/logout must still be verified manually after deploying to Vercel + Railway.**

---

## 5. SSE Streaming & Proxy Compatibility

- Backend sets `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`, and sends `: heartbeat\n\n` every `15s`.
- Ensure Railway / Vercel function timeout covers `AGENT_TIMEOUT_MS` (`60s` default; recommend `>= 90s` read timeout).
- Verify Vercel Hobby/Pro serverless streaming timeout limits during post-deployment smoke tests for `POST /api/agent/chat/stream` and `GET /api/orders/:orderId/stream`.

---

## 6. Post-Deployment Smoke Checks (Windows PowerShell)

```powershell
$API = "https://twiggyapi-production-bdc9a223.up.railway.app"
$APP = "https://twiggy-genie-red-one.vercel.app"

# 1. Backend health
Invoke-RestMethod "$API/health"

# 2. Mint an isolated evaluator token (official contract)
$tok = (Invoke-RestMethod -Method Post -Uri "$API/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token

# 3. Verify remote MCP tool discovery (exact 8 tools)
Invoke-RestMethod -Method Post -Uri "$API/mcp" `
  -Headers @{ Authorization = "Bearer $tok"; Accept = "application/json, text/event-stream" } `
  -ContentType "application/json" `
  -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# 4. Verify frontend loads
Invoke-WebRequest "$APP/" -UseBasicParsing | Select-Object StatusCode
```

5. **Manual Incognito check (required):** Open an Incognito browser window at `https://twiggy-genie-red-one.vercel.app`, sign up/sign in, reload the page to confirm the session persists, send `"spicy veg under 300"`, preview and verify cart state, then sign out.
