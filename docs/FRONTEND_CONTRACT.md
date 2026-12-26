# Frontend Integration Contract — Twiggy Genie (`apps/web` → `apps/api`)

Exact implemented HTTP & SSE contracts for Phase 5 frontend implementation. Shared Zod schemas and TypeScript types are exported from `@twiggy/shared`.

## Browser Authentication, CORS & Deployment

- **Base URL:** `NEXT_PUBLIC_API_URL` (local: `http://localhost:4000`).
- **Browser Auth:** Better Auth `HttpOnly` session cookies (`credentials: "include"` on every `fetch`).
- **CORS:** API allows `WEB_ORIGIN` (local: `http://localhost:3000`) with `credentials: true` and headers `Content-Type`, `Authorization`, `Accept`, `Mcp-Session-Id`, `MCP-Protocol-Version`, `Last-Event-ID`.
- **Production Deployment Recommendation:** Route `/api/*` via Next.js rewrites or attach `app.` + `api.` subdomains on the same registrable domain so `SameSite=Lax; Secure` cookies stay first-party.
- **Alternative (Evaluators / API Clients):** `Authorization: Bearer <token>` from `POST /api/eval/token`. Never store eval tokens in browser `localStorage` for normal users.

---

## 1. Authentication (Better Auth `/api/auth/*`)

- **Signup:** `POST /api/auth/sign-up/email` — `{ name, email, password }` → `200 { user, token? }` + `Set-Cookie`. (Reserved domain `@eval.twiggy-genie.invalid` is blocked.)
- **Login:** `POST /api/auth/sign-in/email` — `{ email, password }` → `200 { user }` + `Set-Cookie`.
- **Current Session:** `GET /api/auth/get-session` → `200 { session, user }` or `null`.
- **Logout:** `POST /api/auth/sign-out` → `200` (clears session cookie).

## 2. Profile Management

- **`GET /api/profile`** → `200 { profile: UserProfile | null, isComplete: boolean, missingFields: string[] }`
- **`PATCH /api/profile`** — `{ city?, address?, lat?, lng?, diet?, allergens?, defaultBudgetInr? }` → `200 ProfileResponse`
  - Omitted `allergens` preserves existing allergies; explicit `[]` clears intentionally.
  - Rejects ownership/role fields (`400 VALIDATION_ERROR`).

## 3. Conversations (Persistent, User-Scoped)

- **`POST /api/conversations`** — `{ title? }` → `201 ConversationSummaryDto`
- **`GET /api/conversations?limit=20&offset=0`** → `200 { conversations: ConversationSummaryDto[], pagination }`
- **`GET /api/conversations/:conversationId`** → `200 ConversationSummaryDto` (`403` foreign, `404` missing/archived)
- **`GET /api/conversations/:conversationId/messages?limit=50&offset=0`** → `200 { messages: ConversationMessageDto[], pagination }` (ordered by `seq ASC`; never exposes raw `confirmation_id`)
- **`DELETE /api/conversations/:conversationId`** → `200 { archived: true }` (never deletes completed orders)

```ts
interface ConversationSummaryDto {
  id: string;
  title: string;
  approvalState:
    | "IDLE"
    | "AWAITING_CLARIFICATION"
    | "AWAITING_ORDER_APPROVAL"
    | "AWAITING_ADDITIONAL_APPROVAL"
    | "ORDER_PLACED";
  pendingApproval?: {
    round: 1 | 2;
    totalInr: number;
    expiresAt: string;
    cartVersion: number;
    requiresHighValueConfirmation: boolean;
    requiresDefaultBudgetConfirmation: boolean;
    reasons: string[];
    requiredNextAction: string;
  } | null;
  lastOrderId: string | null;
  turnNumber: number;
  version: number;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
}
```

## 4. Agent Chat (Non-Streaming JSON)

- **`POST /api/agent/chat`**
  - Request: `{ message: string, conversationId?: string, clientMessageId?: string }`
  - Response (`200`, or `429` rate limited, `502` provider unavailable):
    `{ conversationId, message, status, recommendations, trace, cart, pendingApproval, approvalState, lastOrderId, usage, latencyMs, timings?, errorDiagnostic? }`
  - Status values include `"completed"`, `"recovered_after_model_error"`, and **`"recovered_with_results"`** (emitted with `usage.fallbackUsed: true` when a verified catalogue search succeeded before a later model step timed out or errored — recommendation cards remain intact and receive a deterministic grounded summary).
  - Enriched recommendation items include `restaurantId`, `restaurantName`, `dishId?`, `dishName?`, `priceInr?`, `rating?`, `etaMinutes?`, `spiceLevel?`, `vegType?`, `jainFriendly?`, `declaredAllergens?`, `withinDefaultBudget?`, `cuisine?`, `isOpen?`.

## 5. Streaming Agent Chat (SSE over `POST`)

- **`POST /api/agent/chat/stream`**
  - Same request body as `/api/agent/chat`.
  - Response headers: `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
  - Heartbeat comment every `15s`: `: heartbeat\n\n` (ignore lines starting with `:`).
  - **Every event envelope (`SseEventEnvelope`):**
    ```ts
    interface SseEventEnvelope {
      event:
        | "conversation_started"
        | "message_started"
        | "agent_status"
        | "tool_started"
        | "tool_completed"
        | "tool_failed"
        | "cart_updated"
        | "recommendations"
        | "approval_required"
        | "text_delta"
        | "order_created"
        | "order_updated"
        | "usage"
        | "response_completed"
        | "error";
      conversationId: string;
      turnId: string;
      seq: number; // monotonic per turn
      timestamp: string;
      payload: Record<string, unknown>;
    }
    ```
  - **Never exposed:** raw `confirmation_id`, bearer tokens, cookies, API keys, system prompts, or hidden model reasoning.

### Consuming `POST /api/agent/chat/stream` in `apps/web`

```ts
export async function streamChat(
  body: { message: string; conversationId?: string; clientMessageId?: string },
  onEvent: (evt: SseEventEnvelope) => void,
  signal?: AbortSignal,
) {
  const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/agent/chat/stream`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`Stream failed: ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
      if (dataLine) onEvent(JSON.parse(dataLine.slice(6)));
    }
  }
}
```

## 6. Cart, Preview, Checkout & State Sync

- `GET /api/cart` → `CartDto`
- `POST /api/cart/items` — `{ dishId, quantity?, mode?: "add"|"set", replaceDishId?, expectedCartVersion?, constraints? }` → `CartDto`
- `PATCH /api/cart/items/:dishId` — `{ quantity?, replaceWithDishId?, expectedCartVersion?, constraints? }` → `CartDto`
- `DELETE /api/cart/items/:dishId?expectedCartVersion=` → `CartDto`
- `DELETE /api/cart?expectedCartVersion=` → `CartDto`
- `POST /api/orders/preview` → `OrderPreviewResponse` (UI displays summary + asks user to confirm)
- `POST /api/orders` — `{ confirmation_id }` → `201 OrderDto` or `409 ADDITIONAL_CONFIRMATION_REQUIRED` `{ error, challenge: { confirmation_id, round: 2, totalInr, reasons, requiredNextAction } }`
- **State sync rule:** Whenever the SSE stream emits `cart_updated`, `order_created`, `approval_required`, or `response_completed`—or after a page refresh—refresh `GET /api/cart` and `GET /api/conversations/:id/messages` as the authoritative source of truth.

## 7. Order History, Live Tracking SSE & Cancellation

- `GET /api/orders?limit=20&offset=0` → `{ orders: OrderDto[], pagination }`
- `GET /api/orders/:orderId` → `OrderDto`
- `GET /api/orders/:orderId/track` → `OrderTrackingDto`
- **`GET /api/orders/:orderId/stream`** (SSE)
  - Verifies ownership BEFORE opening headers (`404` for unknown/foreign).
  - Emits `order_status` immediately on connect, emits on each actual status transition (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` or `CANCELLED`), and emits `order_terminal` before closing cleanly.
  - Safe to reconnect: emits latest reconciled authoritative status immediately without duplicating chat messages.
- `POST /api/orders/:orderId/cancel` → `200 OrderDto` (allowed in `PLACED`/`ACCEPTED`; `409 CANCELLATION_NOT_ALLOWED` later).

## 8. Standard Error Format

```json
{
  "error": {
    "code": "CONVERSATION_BUSY",
    "message": "Another message in this conversation is still being processed. Please wait a moment."
  }
}
```

Key codes: `UNAUTHENTICATED` (`401`), `FORBIDDEN` (`403`), `NOT_FOUND` / `CONVERSATION_NOT_FOUND` / `ORDER_NOT_FOUND` (`404`), `CONVERSATION_BUSY` / `RESTAURANT_CONFLICT` / `CART_VERSION_CONFLICT` / `ADDITIONAL_CONFIRMATION_REQUIRED` / `CANCELLATION_NOT_ALLOWED` (`409`), `DIET_CONFLICT` / `ALLERGEN_CONFLICT` / `ALLERGEN_INFORMATION_INSUFFICIENT` / `EXPLICIT_BUDGET_EXCEEDED` (`400`/`409`), `VALIDATION_ERROR` (`400`).
