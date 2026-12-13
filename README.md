# Porto — Personal Net Worth & Investment Tracker

A full-stack web application for tracking personal net worth across crypto, Thai/US stocks, mutual funds, deposits, and liabilities. Default base currency is USD, with concurrent dual-currency display support for both USD and THB. Each asset is denominated in its own native currency (THB or USD), set at creation. Live prices via Binance + Yahoo Finance. A savings-rate view shows how much new money you put in each month, quarter or year, and what % of your portfolio that is. AI agents (Hermes Agent, Claude, etc.) can read your data through a read-only **MCP** endpoint. Deployable as a single service on Railway.

**Current version:** `1.0.14`

## Stack

| Layer | Tech |
|-------|------|
| Frontend | React 19 · Vite 8 · TypeScript 6 · Tailwind CSS 4 |
| State | TanStack Query (server) · Zustand (client) |
| Backend | NestJS 12 · TypeORM · PostgreSQL (Node ≥ 24.9) |
| Auth | JWT (bcrypt passwords) · read-only API tokens |
| AI access | MCP (Streamable HTTP) via `@modelcontextprotocol/sdk` |
| Prices | Binance API · Yahoo Finance API |
| Deploy | Railway (single service — NestJS serves React build) |

## Local Development

The fastest way to start the application is using the root workspace scripts:

### Quick Start

```bash
# 1. Install root dependencies (which installs concurrently)
npm install

# 2. Start PostgreSQL + backend + frontend in one command
npm run dev:fresh
```

### Alternatively, run components separately:

#### 1. Start PostgreSQL

```bash
docker compose up -d
```

`docker-compose.yml` runs **PostgreSQL 16** (the same version CI uses) on **port 5435**, mapped from container port 5432 so it does not clash with a local Postgres install. Data is kept in the `porto-pgdata` volume. The default password is `changeme`, matching `backend/.env.example`. To change it, set `POSTGRES_PASSWORD` in a root `.env` file. To reset the database, run `docker compose down -v`.

#### 2. Start Backend & Frontend Concurrently

```bash
npm run dev
```

#### Or Run Individually

**Backend:**
```bash
cd backend
npm install
npm run start:dev
```
Backend runs at `http://localhost:3002`. API prefix: `/api`.

**Frontend:**
```bash
cd frontend
npm install
npm run dev
```
Frontend runs at `http://localhost:5174`. In dev mode, API calls go directly to `http://localhost:3002/api`.

## Environment Variables

### Backend (`backend/.env`)

```env
DB_HOST=localhost
DB_PORT=5435
DB_USERNAME=postgres
DB_PASSWORD=changeme
DB_DATABASE=porto
JWT_SECRET=your-secret-key-here-at-least-32-chars
JWT_EXPIRES_IN=7d
PORT=3002
ENABLE_DEMO=false
ENABLE_REGISTER=true
```

> `JWT_SECRET` is required and must be at least 32 characters — the app refuses to boot without it (no fallback).

- `ENABLE_DEMO`: Enables or disables the "Try Demo" button on the login screen and blocks/allows the backend seeder endpoint (default: `false`).
- `ENABLE_REGISTER`: Enables or disables user registration frontend tab and blocks/allows backend signups (default: `true`).

### Railway (production)

Set these in the Railway service dashboard:

```
DATABASE_URL=<provided by Railway Postgres plugin>
JWT_SECRET=<strong random string, >= 32 chars>
JWT_EXPIRES_IN=7d
NODE_ENV=production
ENABLE_DEMO=false
ENABLE_REGISTER=true
CORS_ORIGINS=            # optional, comma-separated; empty = closed (SPA is served same-origin)
```

When `DATABASE_URL` is set it takes precedence over individual `DB_*` vars. SSL is enabled automatically for non-localhost URLs.

In production the schema is managed by TypeORM migrations applied automatically on boot (`synchronize` is dev-only). After changing an entity, generate and commit a migration. To create a migration, start a scratch database, run `DB_DATABASE=<scratch> npm run migration:run` in `backend/`, then `DB_DATABASE=<scratch> npm run migration:generate -- src/migrations/Name`, and commit the file.

## Project Structure

```
porto/
├── frontend/               # React 19 + Vite + TypeScript
│   ├── index.html          # SPA entry — favicon/app-icon <head> tags
│   ├── public/             # Static assets: icon PNG set + site.webmanifest
│   └── src/
│       ├── api/            # Axios client with JWT interceptor
│       ├── components/     # TopNav, LiveTicker, SankeyCard, 6 modals
│       ├── hooks/          # useApi.ts (TanStack Query wrappers)
│       ├── pages/          # Login, Overview, Portfolios, Transactions,
│       │                   # Liabilities, Settings
│       └── store/          # Zustand store (auth, page, modals, currency)
├── backend/                # NestJS 12 + TypeORM
│   └── src/
│       ├── auth/           # JWT register / login / demo
│       ├── api-tokens/     # Read-only API tokens (for scripts / AI agents)
│       ├── mcp/            # Remote MCP endpoint (read-only tools) + client setup README
│       ├── portfolios/     # Portfolio CRUD
│       ├── assets/         # Asset CRUD (crypto|th|us|fund|deposit)
│       ├── transactions/   # Transaction CRUD (with createdAt timestamp)
│       ├── liabilities/    # Liability CRUD + liability transactions
│       ├── net-worth/      # Summary, history, snapshot
│       ├── prices/         # Binance + Yahoo Finance proxy with in-process cache
│       ├── position/       # Pure avg-cost math engine (no DB)
│       ├── backup/         # Encrypted export & import (AES-256-GCM)
│       ├── logger/         # Custom logging service
│       ├── migrations/     # TypeORM migrations (applied on prod boot)
│       └── seed/           # Demo data seeder + demo-user cleanup cron
├── docker-compose.yml      # Local Postgres 16 on port 5435
└── package.json            # Root workspace scripts
```

## API Routes

All routes are prefixed with `/api` and require a session JWT except auth endpoints. Routes marked † also accept a read-only API token.

```
POST   /api/auth/register
POST   /api/auth/login
POST   /api/auth/demo          # creates isolated demo user with seed data
GET    /api/auth/me                       †
POST   /api/auth/clear         # wipe all user data

GET/POST/PATCH/DELETE  /api/portfolios/:id?
GET/POST/PATCH/DELETE  /api/assets/:id?
GET/POST/DELETE        /api/transactions/:id?
GET/POST/PATCH/DELETE  /api/liabilities/:id?

GET   /api/net-worth/summary               †
GET   /api/net-worth/history?days=365      †
GET   /api/net-worth/savings?period=month  †  # month | quarter | year
POST  /api/net-worth/snapshot

POST  /api/backup/export
POST  /api/backup/import

GET    /api/api-tokens                     # list your tokens (session JWT only)
POST   /api/api-tokens                     # create; plaintext shown once
DELETE /api/api-tokens/:id                 # revoke

POST  /api/mcp                             # MCP endpoint (API token or JWT)

GET   /api/prices/crypto?ids=BTC,ETH         # Binance symbols; usd, + thb with FX
GET   /api/prices/crypto/:coinId/history?days=30
GET   /api/prices/stock/:symbol
GET   /api/prices/stock/:symbol/history?range=1M
GET   /api/prices/fx
```

Besides the † routes above, API tokens are accepted on: `GET /api/portfolios`, `GET /api/portfolios/:id`, `GET /api/assets`, `GET /api/assets/:id`, `GET /api/transactions`, `GET /api/liabilities`, `GET /api/liabilities/transactions`, and every `GET /api/prices/*` route. Every other route rejects a token with 403.

## Build & Deploy (Railway)

### Build all

```bash
npm run build:all
```

Runs: `frontend build → backend build → copy frontend dist → backend/public/`

NestJS serves the React SPA from `backend/public/` and falls back to `index.html` for non-`/api` routes.

### Railway setup

1. Create a Railway project → add a **Postgres** plugin
2. Add a service pointing to this repo
3. Set env vars: `DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `NODE_ENV=production`
4. Railway runs `npm run build:all` then `node dist/main`

## AI Access (MCP)

Porto exposes a remote, **read-only** [MCP](https://modelcontextprotocol.io) server at `POST /api/mcp` (Streamable HTTP, stateless), so an AI agent can analyse your portfolio.

1. In the app, open **Settings → API tokens** and create a token (`porto_…`). Copy it right away, because it is shown only once.
2. Point your client at `https://<your-host>/api/mcp` with the header `Authorization: Bearer porto_…`. Hermes Agent example:

   ```yaml
   mcp_servers:
     porto:
       url: "https://<your-host>/api/mcp"
       headers:
         Authorization: "Bearer ${PORTO_API_TOKEN}"
   ```

Tools: `get_net_worth_summary`, `get_net_worth_history`, `list_holdings`, `list_portfolios`, `list_transactions`, `list_liabilities`, `get_savings_rate`, `get_fx_rate`. None of them can change data.

Setup for Claude Code, Claude Desktop and curl, plus tool arguments, is in [`backend/src/mcp/README.md`](backend/src/mcp/README.md).

## Savings Rate

The Overview page has a **Savings Rate** card with a Month / Quarter / Year toggle. It answers "how much did I save, and how big is that relative to my portfolio?"

- **Savings** = net new money: buys + deposits − sells − withdrawals, fees included. Price gains don't count, and short positions are excluded.
- **% of portfolio** = savings ÷ total assets in the last net-worth snapshot **before** the period started. It shows "—" when there is no earlier snapshot.
- USD trades convert at the fx rate of the snapshot on or before the trade date, or the current rate when there is none.
- The current period is marked as in progress, and the header shows the average % over completed periods.
- If you deposit into a cash asset and then buy stock, also record a withdrawal from the cash asset. Otherwise the same money is counted twice.

Data comes from `GET /api/net-worth/savings?period=month|quarter|year`. The same data is available to AI agents through the `get_savings_rate` MCP tool.

## Demo Mode

`POST /api/auth/demo` creates a fresh isolated user (`is_demo=true`) with seed data: 3 portfolios, 10 assets, 15 transactions, 3 liabilities, 12 months of net-worth history. The Login page has a **Try Demo** button. An hourly cron deletes demo users older than 48 hours (their data cascades away with them).

## Security

- **JWT auth** — global guard, bcrypt passwords, register requires 8+ char passwords. Boot fails without a >= 32 char `JWT_SECRET`.
- **Rate limiting** — `@nestjs/throttler`: 100 req/min global, login 5/min, register 3/min, demo 2/hour per IP (`trust proxy` enabled for Railway).
- **API tokens** — read-only and deny-by-default: a token works only on routes explicitly marked `@AllowApiToken()` (reads only, enforced by a test). Only the SHA-256 hash is stored. You can have up to 10 tokens and revoke any of them in Settings. Demo users cannot create tokens. The MCP endpoint is limited to 60 req/min.
- **Headers** — `helmet` with a CSP allowing only self + Google Fonts.
- **CORS** — closed in production unless `CORS_ORIGINS` is set; dev allows the Vite server.
- **Input validation** — global `ValidationPipe` (whitelist + forbidNonWhitelisted) and symbol regex checks on price endpoints.
- **Schema safety** — production schema changes happen only through committed migrations.

## Data Backup

Users can export and import their entire dataset securely. 
- **Encryption**: Uses **AES-256-GCM** (Node.js built-in `crypto`) to encrypt the JSON payload.
- **Key Derivation**: The password provided by the user is passed through `scrypt` to generate a 256-bit encryption key.
- **Payload**: Includes Portfolios, Assets, Transactions, Liabilities, and Net Worth History.
- **Restore**: Replaces all existing user data with the decrypted payload within a database transaction.

## Design

Design spec in `design_handoff_portfolio_tracker/`. Key tokens:

- Font: Anuphan (Google Fonts)
- Primary: `#b45a3c` · Surface: `#FAF5EC` · Dark: `#3d3328`
- Brand orange (app icon): `#EC6530` · gradient `#F07A45` → `#EC6530` → `#C24A1E`
- Charts: custom SVG — no chart library dependency

### App Icon & Favicon

Brand mark "design 3a" — a sunset-orange squircle with a 3-segment allocation donut and a corner **P**. The rendered PNG set (`favicon-16`, `favicon`, `porto-48`, `apple-touch-icon`, and PWA sizes `porto-192`/`porto-512`) plus `site.webmanifest` live in `frontend/public/` and are wired via the `<head>` of `frontend/index.html` (`theme-color` `#EC6530`). Vite bundles `public/` into the build, so `npm run build:all` ships the icons to `backend/public/` with no extra step. At sizes ≤16px the donut is dropped in favour of a solid "P" for legibility. Source/reference assets are in `design_handoff_portfolio_tracker/`.

### Visualisations

- **Treemap** — net-worth breakdown on the Overview page; uses min-area redistribution for legibility
- **Sankey diagram** — fund-flow visualisation showing portfolio allocations
- **Line / area charts** — price history rendered with raw SVG paths and linear gradients
- **Savings bar chart** — net savings per month / quarter / year with % of portfolio; withdrawals drop below the baseline

All charts are built with vanilla SVG primitives (no D3 or external chart libraries).
