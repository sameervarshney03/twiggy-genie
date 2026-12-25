# MCP Contract — Twiggy Genie (`/mcp`)

This document defines the exact remote Model Context Protocol (MCP) contract exposed by `apps/api` at **`/mcp`** using `@modelcontextprotocol/sdk@1.32.3` with **stateless Streamable HTTP** transport.

## Endpoint & Authentication

- **Endpoint:** `POST /mcp` (stateless Streamable HTTP; `enableJsonResponse: true`)
- **Non-POST methods:** `GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed` with `Allow: POST`.
- **Authentication:** Per-user **`Authorization: Bearer <token>`** ONLY.
  - Tokens are created via `POST /api/eval/token` (32-byte CSPRNG opaque token, stored only as SHA-256 hash in `eval_tokens`).
  - **No silent cookie fallback:** Better Auth session cookies are completely ignored on `/mcp`.
  - Missing, malformed, invalid, expired, or revoked bearer tokens return `401` with `WWW-Authenticate: Bearer realm="twiggy-mcp"`.
- **Origin Validation:** Browser requests with an untrusted `Origin` header are rejected with `403 FORBIDDEN_ORIGIN`. Non-browser MCP clients without an `Origin` header are allowed.
- **No Identity Override:** Tool schemas use strict Zod objects (`.strict()`). Supplying `userId`, `ownerId`, `role`, `price`, `total`, `highValueConfirmed`, `force`, or `bypass` is rejected.

### Future Genie Web-User Credential Plan (Phase 4)

The Genie backend agent will mint or resolve a short-lived, user-bound internal opaque bearer token (or equivalent verified per-user token scoped to the authenticated Better Auth user ID) — never substituting synthetic evaluation identities for real web users — so Genie connects to the exact same `/mcp` server and deterministic guardrails.

---

## Exact Tool List (8 Tools)

1. `search_restaurants` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
2. `get_menu` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
3. `add_to_cart` (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: false`)
4. `view_cart` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
5. `preview_order` (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`) — **Not read-only:** creates persisted confirmation state and invalidates prior pending previews.
6. `place_order` (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: false`)
7. `track_order` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`)
8. `cancel_order` (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: false`)

---

## Tool Schemas & Sanitized Examples

### 1. `search_restaurants`

- **Input (all optional; `{}` allowed):** `query`, `cuisine`, `veg`, `diet`, `allergens`, `jainFriendly`, `minRating`, `minPrice`, `maxPrice`, `maxTotal`, `strictMaxTotal`, `maxEtaMinutes`, `minSpice`, `maxSpice`, `quantity` (default `1`), `sortBy` (`relevance`|`rating`|`price`|`eta`), `limit` (`1..50`, default `20`), `offset` (default `0`).
- **Behavior:** Read-only. Same-dish matching enforced against the authenticated user's profile diet, allergens, and city. Never exposes raw `restaurants.description`. Does **not** persist constraints to cart.
- **Output (`RestaurantSearchResponse`):** `{ city, appliedFilters, results[], pagination, noMatch, alternatives[] }`.

### 2. `get_menu`

- **Input:** `{ restaurant_id (required, e.g. "R001"), ...optional filters above }`.
- **Behavior:** Read-only. Preserves original dish IDs and `spice_level = 0`. Closed or out-of-city restaurants remain visibly `orderable: false`.
- **Output (`RestaurantMenuResponse`):** `{ restaurant, items[], pagination, noMatch }`.

### 3. `add_to_cart`

- **Input:**
  - `dish_id` (required for `add`, `set`, `replace`, `remove`; omit only for `clear`)
  - `quantity` (`1..50`, optional; defaults to `1` for `add`/`replace`, required for `set`)
  - `mode` (`"add"` default | `"set"` | `"replace"` | `"remove"` | `"clear"`)
  - `replaceDishId` (required for `mode: "replace"` — atomic swap validated before deleting original)
  - `expectedCartVersion` (optional optimistic concurrency guard)
  - `constraints` (optional `ConstraintPatch`: `requestedDiet`, `requestedAllergens`, `maxTotalInr`, `strictMaxTotal`, `maxPriceInr`, `maxEtaMinutes`, `minSpice`, `maxSpice`, `reviseExisting`)
- **Behavior:** Persists order-level narrowing constraints on `carts.active_constraints`. Omitting a field never removes an existing hard constraint. Permanent profile restrictions can never be weakened. Rejects cross-restaurant additions with `RESTAURANT_CONFLICT` without clearing cart.
- **Output (`CartDto`):** `{ cartId, cartVersion, restaurant, items[], itemCount, subtotalInr, totalInr, eta, budget, activeConstraints, effectiveDiet, combinedAllergens }`.

### 4. `view_cart`

- **Input:** `{}` (strict empty object).
- **Output (`CartDto`):** Authoritative cart for the authenticated user only.

### 5. `preview_order`

- **Input:** `{ deliveryAddress?, expectedCartVersion?, constraints? }`.
- **Behavior:** Revalidates cart, restaurant availability, city, diet, allergens, and budgets; invalidates prior pending previews; creates an expiring (default 5 min) single-use `confirmation_id` bound to `(userId, cartId, cartVersion, canonicalSnapshotDigest)`. Never places an order.
- **Output (`OrderPreviewResponse`):** `{ confirmation_id, round, expiresAt, cartVersion, restaurant, deliveryAddress, items[], subtotalInr, totalInr, eta, budget, requiresHighValueConfirmation, requiresDefaultBudgetConfirmation, requiredNextAction, activeConstraints, effectiveDiet, combinedAllergens, safetyDisclaimer }`.

### 6. `place_order`

- **Input:** `{ confirmation_id: "<uuid>" }` (strict — NO `highValueConfirmed`, `force`, `price`, `total`, or `userId`!).
- **Output (`PlaceOrderToolOutput`):**
  - **Success (`ORDER_CREATED`):** `{ status: "ORDER_CREATED", orderCreated: true, requiresUserApproval: false, totalInr, requiredNextAction: "NONE", order }`.
  - **Challenge (`ADDITIONAL_CONFIRMATION_REQUIRED`):** returned when total `> INR 2,000` or `> defaultBudgetInr` on round 1 (`isError: false`, **zero orders created**):
    ```json
    {
      "status": "ADDITIONAL_CONFIRMATION_REQUIRED",
      "orderCreated": false,
      "requiresUserApproval": true,
      "confirmation_id": "<new-round-2-uuid>",
      "round": 2,
      "expiresAt": "2026-12-25T09:10:00.000Z",
      "totalInr": 2058,
      "defaultBudgetInr": 5000,
      "reasons": ["Order total (INR 2058) exceeds the INR 2000 high-value confirmation threshold."],
      "requiredNextAction": "HIGH_VALUE_RECONFIRMATION_REQUIRED"
    }
    ```
- **Human Consent Boundary:** The server guarantees separate confirmation rounds and snapshot binding, but **cannot** verify human conversation intent. The calling assistant/MCP client MUST obtain a fresh explicit affirmative human turn for each round and NEVER auto-retry `place_order`.

### 7. `track_order`

- **Input:** `{ order_id: "<uuid>" }`.
- **Output (`OrderTrackingDto`):** `{ orderId, status, restaurantName, etaMinutes, elapsedSeconds, canCancel, isTerminal, createdAt, updatedAt, cancelledAt, timeline[], simulationNotice }`.

### 8. `cancel_order`

- **Input:** `{ order_id: "<uuid>" }`.
- **Behavior:** Allowed during `PLACED` and `ACCEPTED` only; idempotent if already `CANCELLED`. Rejects `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED` with `CANCELLATION_NOT_ALLOWED`.
- **Output (`OrderDto`):** Authoritative updated order snapshot.

---

## Error Format

Business/guardrail errors return MCP `CallToolResult` with `isError: true` and JSON text:

```json
{
  "error": {
    "code": "DIET_CONFLICT",
    "message": "Dish D0005 cannot be added to cart: DIET_CONFLICT."
  }
}
```

Unexpected internal errors are sanitized to `INTERNAL_ERROR` (never exposing stack traces, SQL errors, connection strings, tokens, or raw restaurant descriptions).
