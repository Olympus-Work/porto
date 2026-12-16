# Porto — Claude Code Project Instructions

## Commands

```bash
# Dev
docker compose up -d                    # start local Postgres (port 5435)
npm run dev                             # BE (port 3002) + FE (port 5174) concurrently
npm run dev:fresh                       # docker up + BE + FE (first run / after docker restart)

# Or run separately:
cd backend && npm run start:dev         # NestJS dev server (port 3002)
cd frontend && npm run dev              # Vite dev server (port 5174)

# Build
npm run build:all                       # frontend → backend → copy dist → backend/public/

# Test (Node ≥24.9 — NestJS 12 is ESM-only; Jest loads it via require(esm) + --experimental-vm-modules)
cd backend && npm test                  # Jest unit tests
cd backend && npm run test:e2e        # e2e against real Postgres (needs DB + JWT_SECRET; CI job `e2e`)
```

## Architecture

Single Railway service: NestJS serves the React SPA from `backend/public/` and exposes all API under `/api`. In dev, frontend hits `http://localhost:3002/api` directly (no Vite proxy). Base currency defaults to USD, with concurrent dual-currency display support for both USD and THB.

## Backend Patterns

**TypeORM** — `synchronize: true` in dev only; prod applies committed migrations on boot (`migrationsRun`). After changing an entity, generate a migration against a scratch DB (with `DB_DATABASE=<scratch>`: `npm run migration:run`, then `npm run migration:generate -- src/migrations/Name`) and commit it — prod schema will not update otherwise. Entity list lives in `src/entities.ts` (shared by `app.module.ts` and the CLI `src/data-source.ts`). Numeric columns use `NUMERIC(20,8)` with a `from: parseFloat` transformer — never store JS floats directly.

**JWT Auth** — `JwtAuthGuard` is global; routes opt out with `@Public()`. The `@CurrentUser()` decorator extracts `{ userId, email }` from the token. Boot throws unless `JWT_SECRET` is set and ≥32 chars (no fallback). Register requires `@MinLength(8)` passwords (login stays at 4 for legacy users).

**API tokens** (`src/api-tokens/`) — read-only credentials for scripts/AI agents (MCP), managed in Settings via `GET/POST/DELETE /api/api-tokens` (session JWT only). Format `porto_<43 base64url chars>`; only the SHA-256 is stored, plaintext shown once. `JwtAuthGuard` routes any `Bearer porto_…` to `ApiTokensService.authenticate()` and **denies by default**: a route accepts API tokens only when marked `@AllowApiToken()`. Only mark handlers that never change data.

**MCP** (`src/mcp/`) — remote MCP endpoint `POST /api/mcp` (Streamable HTTP, stateless, JSON responses; GET/DELETE → 405) for AI agents. A fresh `McpServer` is built per request and bound to the caller's userId (`mcp.server.ts`); tools are read-only and shape data in `McpToolsService` (calls other services, never repositories directly). Auth via read-only API token; rate limit 60/min. Client setup: `backend/src/mcp/README.md`. New tools must stay read-only.

**Rate limiting & headers** — `@nestjs/throttler` global 100/min with overrides: login 5/min, register 3/min, demo 2/hour (`trust proxy` set in `main.ts` for Railway). `helmet` adds a CSP allowing only self + Google Fonts; styles keep `'unsafe-inline'` for the SPA's inline style props.

**Savings rate** (`src/net-worth/savings-rate.ts`, pure, no DB) — `GET /api/net-worth/savings?period=month|quarter|year` returns net new money per period. Savings = buys + deposits − sells − withdrawals, fees included, with short assets excluded. USD amounts use the fx of the latest snapshot on or before the trade date, falling back to the current fx. % = savings ÷ `totalAssetsThb` of the latest snapshot strictly before the period start, or null. Dates are bucketed by string slicing, never `new Date()`. Shown in the Overview `SavingsRateCard`.

**Position Service** (`src/position/position.service.ts`) — pure math, no DB. Takes `Transaction[]` sorted oldest→newest, returns `{ quantity, avgCost, totalCost, realizedPnl }`. Used by net-worth and assets services. Do not add DB calls here.

**Prices Service** (`src/prices/prices.service.ts`) — in-process `Map<string, { data, expiresAt }>` cache (60s crypto, 90s stocks). Yahoo Finance requires crumb auth: try direct → if 401, fetch crumb from `query2.finance.yahoo.com/v1/test/getcrumb` → retry. Thai stocks append `.BK` to symbol. Crypto prices come from Binance (batch first, falling back to per-symbol requests then Yahoo for unsupported symbols); THB/USD FX is derived from Yahoo `THB=X` (60s cache). Symbols are regex-validated in `prices.controller.ts` and `encodeURIComponent`-ed into upstream URLs. Mutual funds (type `fund`, THB only) get NAV from Finnomena's public API: the fund list (short_code → fund_id, cached 24h) then `/funds/{id}/nav/q?range=1W` (cached 1h); on failure they fall back to the manual NAV, then avg cost.

**Demo Seed** — `POST /api/auth/demo` creates an isolated `is_demo=true` user then calls `SeedService.seedDemoUser(userId)`. Each demo call creates a brand-new user (no shared demo account). `DemoCleanupService` (`src/seed/demo-cleanup.service.ts`) deletes demo users older than 48h via an hourly cron; FK cascades remove their data.

## Frontend Patterns

**Tailwind tokens** (Tailwind v4, CSS-first) are in `frontend/src/index.css`: colors in `@theme inline` (resolved from per-`[data-theme]` CSS vars), other tokens in `@theme`. There is no `tailwind.config.js`. Custom colors: `surface (#FAF5EC)`, `dark (#3d3328)`, `primary (#b45a3c)`, `muted (#8a7d6c)`, `positive`/`negative` with text+bg variants. Font is `Anuphan` loaded from Google Fonts.

**Currency Display** — Default base currency is USD. All USD numbers are strictly formatted to 2 decimal places. Dual-currency display shows both USD and THB inline/stacked, with the secondary currency (in parentheses) styled smaller (`text-[0.72em]`) for hierarchical clarity.

**Per-Asset Native Currency** — Each asset is denominated in its own native currency (`THB` or `USD`), chosen in `AssetModal` at creation (defaults: crypto/us = USD, th/fund/deposit = THB; th/us should match the Yahoo listing currency). Currency is locked after creation. Transactions (price/fee, and deposit amounts) are stored in the asset's native currency; modals convert from the display currency on entry via `toNative`/`fromNative` helpers. The backend fetches crypto prices in the asset's native currency (`val[currency]`), and aggregation converts native→THB base via `multiplier = asset.currency === 'USD' ? fx : 1`.

**Modal Layout** — Modals (Asset, Transaction, Portfolio, Liability, Price) use `max-w-[440px]`, `py-[26px] px-[28px]`, and `rounded-[24px]`. The Chart modal uses `max-w-[640px]`. Forms use `gap-[14px]`. Labels use `text-[12.5px] font-semibold text-muted mb-[6px]`. Inputs/selects use `py-[10px] px-[14px] rounded-[12px] text-[14px]`. Segmented toggles use `py-[9px] rounded-[12px]`. Cancel/Save footer buttons use `py-[9px] px-[18px]` / `py-[9px] px-[22px]` with `text-[13.5px]`.

**State split** — TanStack Query for all server state (portfolios, assets, transactions, prices). Zustand (`src/store/useStore.ts`) for: `user`, `token`, `page`, `currency` (THB|USD), and modal open/close state. After price refetch, call `POST /api/net-worth/snapshot` to record history.

**Charts** — custom SVG only, no chart library. Area chart `viewBox="0 0 1100 170"` with `linearGradient`. Donut uses CSS `conic-gradient`. Bar chart uses SVG `<rect>` elements.

**Auth persistence** — token stored in `localStorage` as `porto-token-v1`, user as `porto-user-v1`. The Axios interceptor auto-clears both and reloads on 401.

**API client** — `src/api/apiClient.ts` uses `import.meta.env.DEV` to switch baseURL between `http://localhost:3002/api` (dev) and `/api` (prod).

**Favicon & app icons** — Brand mark "design 3a" (sunset-orange squircle + 3-segment allocation donut + corner **P**). The PNG icon set (`favicon-16`/`favicon`/`porto-48`/`apple-touch-icon` + PWA sizes) and `site.webmanifest` live in `frontend/public/` and are wired via `<head>` in `frontend/index.html` (`theme-color #EC6530`). Vite copies `public/` → `dist/`, and `build:all` copies that into `backend/public/` — no separate step. Source/reference assets are in `design_handoff_portfolio_tracker/` (untracked). At ≤16px the donut is dropped and the tile is "P only" for legibility.

## Environment

Local Postgres runs on **port 5435** (not 5432). `docker-compose.yml` runs `postgres:16` (the same version as CI) mapped `5435:5432`, with the `porto-pgdata` volume and password `changeme` (set `POSTGRES_PASSWORD` in a root `.env` to override). This matches `backend/.env.example`.

Toggles:
- `ENABLE_DEMO`: Toggles the frontend "Try Demo" mode and seeder endpoints (default: `false`).
- `ENABLE_REGISTER`: Toggles the signup flow frontend and signup backend endpoint (default: `true`).

Production env vars required on Railway: `DATABASE_URL`, `JWT_SECRET` (≥32 chars), `JWT_EXPIRES_IN`, `NODE_ENV=production`, `ENABLE_DEMO`, `ENABLE_REGISTER`. Optional: `CORS_ORIGINS` (comma-separated; empty = closed, fine since the SPA is same-origin). SSL is auto-enabled for non-localhost `DATABASE_URL`.

## Key Files

| File | Purpose |
|------|---------|
| `backend/src/app.module.ts` | TypeORM config, module wiring, ServeStatic setup |
| `backend/src/main.ts` | Global prefix `/api`, ValidationPipe, CORS, helmet CSP |
| `backend/src/entities.ts` | Shared entity list (app + migration CLI) |
| `backend/src/data-source.ts` | TypeORM CLI DataSource for `migration:*` scripts |
| `backend/src/position/position.service.ts` | Avg-cost engine — keep pure |
| `backend/src/prices/prices.service.ts` | Price proxy + cache |
| `backend/src/seed/seed.service.ts` | Demo data generator |
| `frontend/src/store/useStore.ts` | All client state |
| `frontend/src/api/apiClient.ts` | Axios instance + interceptors |
| `frontend/index.html` | SPA entry — favicon/app-icon `<head>` tags + meta |
| `frontend/public/` | Static assets: icon PNG set + `site.webmanifest` |
| `frontend/src/index.css` | Design tokens (`@theme inline`) + theme vars |
| `package.json` (root) | `build:all` script for Railway |
