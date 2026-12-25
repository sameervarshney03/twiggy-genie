# MCP Setup & Testing Guide (Windows PowerShell)

## 1. Start the API Server

Ensure root `.env` contains valid `DATABASE_URL`, `DIRECT_URL`, `BETTER_AUTH_SECRET`, and `BETTER_AUTH_URL` (never commit or share `.env`).

```powershell
pnpm dev:api
```

The MCP endpoint is served at `http://localhost:4000/mcp` (stateless Streamable HTTP).

## 2. Create an Evaluation Bearer Token

```powershell
$token = (Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
```

Keep `$token` only in your local shell session. Do not paste tokens into committed files, logs, or docs.

## 3. Verify `tools/list` via Raw HTTP POST

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:4000/mcp" `
  -Headers @{
    Authorization = "Bearer $token"
    Accept = "application/json, text/event-stream"
  } `
  -ContentType "application/json" `
  -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | ConvertTo-Json -Depth 10
```

## 4. Call All 8 Tools (JSON-RPC Examples)

Replace `<ID>` placeholders with values returned from prior calls:

```powershell
# Helper function for quick PowerShell calls
function Invoke-McpTool($name, $argsObj) {
  $body = @{
    jsonrpc = "2.0"
    id = 1
    method = "tools/call"
    params = @{ name = $name; arguments = $argsObj }
  } | ConvertTo-Json -Depth 10
  Invoke-RestMethod -Method Post -Uri "http://localhost:4000/mcp" `
    -Headers @{
      Authorization = "Bearer $token"
      Accept = "application/json, text/event-stream"
    } `
    -ContentType "application/json" -Body $body
}

Invoke-McpTool "search_restaurants" @{ maxTotal = 300; strictMaxTotal = $true; minSpice = 3; maxEtaMinutes = 30 }
Invoke-McpTool "get_menu" @{ restaurant_id = "R001" }
Invoke-McpTool "add_to_cart" @{ dish_id = "D0001"; quantity = 1 }
Invoke-McpTool "view_cart" @{}
Invoke-McpTool "preview_order" @{}
Invoke-McpTool "place_order" @{ confirmation_id = "<confirmation-uuid>" }
Invoke-McpTool "track_order" @{ order_id = "<order-uuid>" }
Invoke-McpTool "cancel_order" @{ order_id = "<order-uuid>" }
```

## 5. Connect with MCP Inspector

> **Honest status note:** Automated tests use the official `@modelcontextprotocol/sdk` `Client` + `StreamableHTTPClientTransport` directly. Manual visual inspection with the MCP Inspector GUI was **not** executed during Phase 3 implementation.

To inspect manually:

1. Start `pnpm dev:api` and obtain a fresh `$token` (Step 2).
2. Launch Inspector:
   ```powershell
   npx @modelcontextprotocol/inspector
   ```
3. In the Inspector UI:
   - **Transport Type:** `Streamable HTTP`
   - **URL:** `http://localhost:4000/mcp`
   - **Custom Header:** `Authorization: Bearer <your-eval-token>`
4. Click **Connect**, open **Tools**, verify exactly 8 tools appear with input/output schemas and annotations, and run tool calls interactively.

## 6. Run Automated MCP Verification (Isolated Test Branch)

Requires `RUN_DB_INTEGRATION_TESTS=true` and `TEST_DATABASE_URL` pointing to an isolated Neon testing branch (never production):

```powershell
pnpm test:integration
pnpm mcp:smoke
```

## Troubleshooting

- **`401 UNAUTHENTICATED` / `MALFORMED_AUTH_HEADER`:** Ensure header is exactly `Authorization: Bearer <token>` (cookies are ignored on `/mcp`).
- **`401 TOKEN_EXPIRED` / `TOKEN_REVOKED`:** Mint a fresh token via `POST /api/eval/token`.
- **`403 FORBIDDEN_ORIGIN`:** Browser clients must originate from `WEB_ORIGIN` (default `http://localhost:3000`). Non-browser clients omitting `Origin` are permitted.
- **`405 Method Not Allowed` on `GET`/`DELETE`:** Expected in stateless Streamable HTTP mode; send JSON-RPC requests via `POST /mcp`.
- **`ADDITIONAL_CONFIRMATION_REQUIRED` from `place_order`:** Expected round-1 challenge for orders `> INR 2,000` or `> defaultBudgetInr`. Obtain fresh explicit user approval and resubmit with the returned round-2 `confirmation_id`.
