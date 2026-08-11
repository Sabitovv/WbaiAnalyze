# Agent Instructions

## Project Overview

**WbaiAnalyze** is a single-tenant web application for calculating and tracking daily profitability of sellers on the Wildberries (WB) Kazakhstan marketplace. The system combines a manual daily profit calculator with automated data imports from the official WB APIs (statistics, adverts, finance), stores historical data in PostgreSQL, and provides dashboards, reports, and manager attribution for business owners and employees.

The repository contains two independent npm projects with no root `package.json`:

- `backend/` — Express 5 API server (CommonJS, Node.js 20).
- `my-react-app/` — React 19 SPA bundled with Vite 8 (ES modules).

## Technology Stack

| Layer | Technology |
|-------|------------|
| Backend runtime | Node.js 20, Express 5, native `fetch` |
| Database | PostgreSQL 16, `pg` driver |
| Frontend | React 19, Vite 8, vanilla CSS custom properties |
| Build tooling | Vite dev server + production build; nginx static serving in Docker |
| Testing | Node.js built-in test runner (`node:test`) in backend only |
| Containerization | Docker, Docker Compose, `node:20-alpine`, `nginx:alpine`, `postgres:16-alpine` |
| External APIs | Wildberries Statistics API v5, Advert API v2/v3, Common API; open.er-api.com / CBR RUB→KZT rate |

## Repository Layout

```
.
├── backend/
│   ├── index.js                  # Express entrypoint + inline startup migrations + API routes
│   ├── migrate.js                # Baseline schema/seed script (run by entrypoint.sh)
│   ├── db.js                     # PostgreSQL pool from DATABASE_URL
│   ├── wb.js                     # Wildberries API client, logistics math, catalog matching, import logic
│   ├── scheduler.js              # Background WB import scheduler (every 6 hours via app.listen)
│   ├── catalogTemplates.js       # Product template names + article→template inference
│   ├── dateUtils.js              # Date normalization helpers
│   ├── wbImportValidation.js     # Import row validation, candidate preparation
│   ├── wbImportJournal.js        # Import run journal + safe issue serialization
│   ├── managerAssignments.js     # Campaign→manager regex assignment + ad-share rebuild
│   ├── entrypoint.sh             # Docker entrypoint: migrate then start server
│   ├── Dockerfile
│   ├── package.json
│   ├── scripts/                  # One-off maintenance scripts (reimport, recalc, backfill)
│   └── test/                     # Node:test suites
├── my-react-app/
│   ├── src/
│   │   ├── App.jsx               # Entire React app: all screens, state, calculations
│   │   ├── api.js                # `/api` fetch wrapper
│   │   ├── main.jsx              # React root
│   │   └── styles.css            # Global CSS variables + component styles
│   ├── vite.config.js            # Dev proxy `/api` → localhost:3001
│   ├── nginx.conf                # Production nginx: `/api` proxy to backend:3001
│   ├── Dockerfile
│   ├── eslint.config.js
│   └── package.json
├── docker-compose.yml            # db (5433→5432), backend (3001 internal), frontend (3000→80)
├── .env.docker                   # Docker env template (tokens/credentials)
├── docs/
│   └── wb-auto-import.md         # Decision log for WB auto-import
├── wb-ads-integration.md         # Checklist for WB adverts integration
└── README.md
```

## Build, Run and Test Commands

### Local development

| Task | Command |
|------|---------|
| Install backend dependencies | `cd backend && npm ci` |
| Install frontend dependencies | `cd my-react-app && npm ci` |
| Run backend dev server | `cd backend && node index.js` |
| Run frontend dev server | `cd my-react-app && npm run dev` |
| Frontend lint | `cd my-react-app && npm run lint` |
| Lint focused file | `cd my-react-app && npx eslint src/App.jsx` |
| Frontend production build | `cd my-react-app && npm run build` |
| Preview production build | `cd my-react-app && npm run preview` |
| Backend tests | `cd backend && npm test` (runs `node --test test/*.test.js`) |
| Backend baseline migrate | `cd backend && node migrate.js` |

### Docker

| Task | Command |
|------|---------|
| Full stack with env file | `docker-compose --env-file .env.docker up --build` |
| Postgres only | `docker-compose up db` |

### Runtime URLs

- Frontend: `http://localhost:3000`
- Backend API (direct): `http://localhost:3001`
- Postgres (host): `localhost:5433` → container `5432`
- Vite dev proxy forwards `/api` to `http://localhost:3001` automatically.

## Runtime Architecture

1. **Entrypoint** (`backend/entrypoint.sh`) runs `node migrate.js` then `node index.js`.
2. `backend/index.js` performs additional startup `ALTER TABLE` / `CREATE TABLE IF NOT EXISTS` compatibility migrations inline, then binds Express to `process.env.PORT || 3001`.
3. `backend/scheduler.js` attaches a `setInterval` inside `app.listen()` that triggers background WB imports every 6 hours.
4. `backend/index.js` also starts an initial product sync 5 minutes after boot, then daily.
5. The frontend is served as static files by nginx; `/api/` is proxied to the backend service.

## Key Backend Modules

| File | Responsibility |
|------|----------------|
| `index.js` | HTTP routes for auth, users, cabs, catalog, history, teams, goals, dashboard, reports, WB scheduler endpoints; startup schema patches. |
| `wb.js` | WB API calls (`reportDetailByPeriod`, adverts, finance reports, product list), token resolution, rate fetching, logistics formula `logRub`, catalog matching, import orchestration. |
| `scheduler.js` | Periodic import of yesterday / last 7 days / last 30 days across all configured cabinets; concurrency=3; pauses between requests to respect WB rate limits. |
| `migrate.js` | Idempotent baseline schema including users, catalog, cabs, history, wb_sales, wb_manager_sales, wb_advert_stats, wb_finance_daily_details, etc. |
| `catalogTemplates.js` | Hard-coded product templates; article/subject inference to map WB articles to catalog templates; accessory detection. |
| `wbImportValidation.js` | Validates and prepares financial rows before upsert; detects currency, date, document type. |
| `wbImportJournal.js` | Tracks `wb_import_runs` and sanitizes issues (redacts tokens/keys). |
| `managerAssignments.js` | Regex-based campaign assignment to managers and rebuild of manager-level sales aggregates. |

## Key Frontend Modules

| File | Responsibility |
|------|----------------|
| `App.jsx` | Single-file application with all screens: login, calculator, dashboard, history, reports, summaries, managers report, teams, company view, products, admin panel. |
| `api.js` | Centralized `fetch` wrapper for every `/api` endpoint. |
| `styles.css` | Global CSS variables for dark/light themes and all component styling. |

Main navigation tabs (`NAV` in `App.jsx`): Дашборд, История, Отчёт, Менеджеры, Сводки, Команды, Компания, Товары, Администратор (admin only). A `calc` view also exists but is not shown in the main nav.

## Database Highlights

- Core tables: `users`, `catalog`, `cabs`, `history`, `history_items`, `teams`, `team_members`, `user_goals`, `user_cabs`.
- WB-imported tables: `wb_sales`, `wb_manager_sales`, `wb_manager_sales_detail`, `wb_advert_stats`, `wb_advert_campaign_assignments`, `wb_order_stats`, `wb_finance_reports`, `wb_finance_daily_details`, `wb_import_runs`, `app_settings`.
- Schema changes usually require both `backend/migrate.js` and inline compatibility SQL in `backend/index.js`.

## Code Style and Conventions

- **Backend**: CommonJS, 2-space indentation, `async/await`, explicit transaction blocks with `BEGIN`/`COMMIT`/`ROLLBACK`, Russian comments and UI-facing strings.
- **Frontend**: ESM, React functional components + hooks, inline styles with CSS custom properties, Russian UI text.
- Keep UI text and domain comments in Russian unless the file is external/tooling documentation.
- Do **not** introduce React Router, Redux/Zustand, TypeScript, CSS modules, or backend layering unless a task explicitly asks for a structural refactor.
- Minimal changes preferred: scoped edits only to files/modules implied by the task.

## Testing

- Backend uses Node.js built-in test runner. Tests live in `backend/test/*.test.js`.
- Frontend has no test script.
- Run backend tests with `cd backend && npm test`.
- There is also a consistency checker script: `node scripts/check-report-consistency.js <baseUrl> <dateFrom> <dateTo> [cabId]`.

## Security Considerations

- **No session/JWT middleware**: auth is app-level only. The frontend stores `wb_user` in `localStorage`; the backend trusts the user identity sent by the client for operations such as history creation. Do not assume API routes are protected from spoofed user IDs.
- **WB tokens** are stored in `cabs.wb_token` and fall back to the `WB_TOKENS` environment variable. `GET /api/cabs/:id` and `PUT /api/cabs/:id` deliberately exclude `wb_token` from responses.
- `.env.docker` and `backend/.env` may contain API keys/tokens. Never paste token values into logs, docs, commits, or responses.
- Backend uses `bcryptjs` for password hashing. Default seeded admin is `admin` / `admin123`.
- `wbImportJournal.js` redacts authorization tokens and JWT-like strings from persisted import issues.

## Common Change Patterns

- **Schema change**: update `backend/migrate.js` **and** add `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` in `backend/index.js`.
- **API change**: update `backend/index.js`, `my-react-app/src/api.js`, and the relevant screen/state in `App.jsx`.
- **Profit/logistics formula change**: keep `logRub` in `App.jsx` synchronized with `logRub` in `backend/wb.js`.
- **WB token source priority**: per-cabinet `cabs.wb_token` → `WB_TOKENS` env fallback.

## Manual Smoke Path

After DB seed / Docker startup:

1. Log in as `admin` / `admin123`.
2. Create a cabinet in Администратор → Кабинеты.
3. Add products in Администратор → Товары with dimensions and article.
4. Create a calculator record on the main view.
5. Check История, Отчёт, Сводки, and manager reports.

## Commit Attribution

AI commits MUST include:

```
Co-Authored-By: (the agent model's name and attribution byline)
```
