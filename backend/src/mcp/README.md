# Porto MCP server

Porto exposes a remote MCP (Model Context Protocol) endpoint so AI agents can read your net-worth data. All tools are read-only — an agent can never change your portfolio through this endpoint.

**Endpoint:** `https://<your-porto-host>/api/mcp` (your Railway domain)
**Transport:** Streamable HTTP, stateless, JSON responses. `POST` only; `GET` and `DELETE` return `405`.
**Rate limit:** 60 requests/minute.

## Create a token

1. In the app, open **Settings → API tokens** and create a new token.
2. Copy it immediately — the plaintext (`porto_…`) is shown only once.
3. To revoke, delete the token in the same Settings screen.

Use an API token rather than a session JWT: a JWT also works but expires, while the token is long-lived. Pass it as `Authorization: Bearer porto_…`.

## Connect a client

### Hermes Agent

Add to `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  porto:
    url: https://<your-porto-host>/api/mcp
    headers:
      Authorization: "Bearer ${PORTO_API_TOKEN}"
```

Put the token in `~/.hermes/.env`:

```
PORTO_API_TOKEN=porto_…
```

Then run `/reload-mcp` in a chat to pick up the server.

### Claude Code

```bash
claude mcp add --transport http porto https://<your-porto-host>/api/mcp --header "Authorization: Bearer porto_…"
```

### Claude Desktop (via mcp-remote)

Claude Desktop's built-in remote connectors expect OAuth, so pass the bearer token through the `mcp-remote` bridge instead. In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "porto": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://<your-porto-host>/api/mcp", "--header", "Authorization:${PORTO_AUTH}"],
      "env": { "PORTO_AUTH": "Bearer porto_…" }
    }
  }
}
```

### curl smoke test

Initialize, then list tools (the server is stateless, so each request stands alone):

```bash
curl -sS -X POST "https://<your-porto-host>/api/mcp" \
  -H "Authorization: Bearer porto_…" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
```

```bash
curl -sS -X POST "https://<your-porto-host>/api/mcp" \
  -H "Authorization: Bearer porto_…" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

## Tools

| Tool | Parameters | Returns |
|------|------------|---------|
| `get_net_worth_summary` | — | `asOf`, `fxThbPerUsd`, and `totalAssets`, `totalLiabilities`, `netWorth`, `todayPl`, `totalCost`, each as `{thb, usd}` (live prices) |
| `get_net_worth_history` | `days` (int 1–3650, optional; omit for full history) | Array of daily snapshots, oldest first: `{date, netWorthThb, totalAssetsThb, totalLiabilitiesThb, fxThbPerUsd}` |
| `list_holdings` | `portfolio` (name or id, optional), `type` (`crypto`/`th`/`us`/`fund`/`deposit`, optional), `include_closed` (bool, optional) | Array of open positions: symbol, name, currency, direction, `quantity`, `avgCost`, `currentPrice`, `marketValue` (native + `marketValueThb`), `costBasis`, `unrealizedPl`/`unrealizedPlPct`, `realizedPl`, `change24hPct` |
| `list_portfolios` | — | Array of `{id, name, holdings, marketValueThb}` |
| `list_transactions` | `symbol`, `portfolio`, `side` (`buy`/`sell`/`deposit`/`withdraw`), `from` / `to` (`YYYY-MM-DD`, inclusive), `limit` (int 1–500, default 100) — all optional | `{total, returned, transactions[]}` — newest first, each row with date, side, symbol, portfolio, currency, quantity, price, fee, total |
| `list_liabilities` | — | Array of `{id, name, currency, amount, amountThb}` |
| `get_savings_rate` | `period` (`month`/`quarter`/`year`, default `month`), `last` (int 1–240, optional: most recent N periods) | Array, oldest first: `{period, start, end, inflowThb, outflowThb, netSavingsThb, netSavingsUsd, startValueThb, startValueDate, pctOfStart, isPartial}`. Savings = buys + deposits − sells − withdrawals (fees included, shorts excluded); `pctOfStart` = savings ÷ total assets in the last snapshot before the period (null if none) |
| `get_fx_rate` | — | `{thbPerUsd}` |

## Notes

- **Currencies** — Totals are in THB with a USD equivalent (`fxThbPerUsd` = THB per 1 USD). Per-asset prices, costs, and P&L are in the asset's own currency (`THB` or `USD`), always labeled.
- **Short positions** count negatively toward assets and portfolio value; their unrealized P&L is `cost − value`.
- **Read-only** — no tool writes data; the endpoint also enforces a 60 req/min rate limit.
- **Privacy** — tool results contain your financial data and are sent to whatever model provider the agent you connect uses. Only connect providers you trust.
- **claude.ai (web/mobile)** — its hosted connectors require OAuth, which Porto does not implement yet. Use one of the clients above.
