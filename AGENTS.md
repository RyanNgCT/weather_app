# Repository guidance

## Project and layout

- Weather Starter is a TypeScript app for saved Singapore locations and their latest weather snapshots. Use npm from this directory; `frontend` and `backend` are npm workspaces sharing the root `package-lock.json`.
- `backend/src/server.ts` exports `createApp`. Express serves `/api/*`, Vite middleware in development, and `frontend/dist` in production. Keep frontend API calls relative to `/api`; development uses one server process.
- `backend/src/routes/locations.ts` handles location CRUD and refresh. `weather.ts` handles provider requests, parsing, caching, and geographic matching. `db.ts` handles persistence; `schema.ts` defines Drizzle tables and `WeatherSnapshot`.
- `backend/drizzle/` contains migrations and their metadata. `drizzle.config.ts` points to the schema and local SQLite database.
- `frontend/src/api.ts` contains HTTP helpers; `types.ts` defines frontend contracts. React context in `state/store.tsx` owns locations, selection, pending actions, and errors.
- `frontend/src/components/` contains the dashboard, location form, forecasts, metric tiles, and Leaflet map. `state/theme.tsx` owns theme selection and persistence.
- `scripts/` contains development, production, health-check, and database-reset launchers.
- Consult `README.md` for setup and product context, but verify behavior against source and tests: its feature-task list includes features already implemented and some older endpoint descriptions.

## Commands

Run these from the repository root:

| Command | Purpose |
| --- | --- |
| `npm install` | Install workspace dependencies |
| `npm run dev` | Launch Express + Vite through Portless; normally `http://weather-starter.localhost:1355` |
| `npm run build` | Type-check and build frontend, then compile backend into `backend/dist` |
| `npm start` | Serve the compiled app in production mode; build first |
| `npm test` | Run backend Vitest tests |
| `npm run test:watch` | Watch backend tests |
| `npx vitest run backend/src/weather.test.ts` | Run provider tests only |
| `npx vitest run backend/src/routes/locations.test.ts` | Run route tests only |
| `npm run doctor` | Check a running server's `/health` and `/api/locations` |
| `npm run db:generate` | Generate migrations after schema changes |
| `npm run db:migrate` | Apply migrations to the configured database |

- Node must support the built-in `node:sqlite` module used by `db.ts`; Node 24 is available in the current environment.
- `doctor` defaults to `http://127.0.0.1:3000`. With Portless, set `WEATHER_STARTER_URL` to the actual printed URL. In PowerShell: `$env:WEATHER_STARTER_URL = 'http://weather-starter.localhost:1355'`.
- `.env.example` documents optional `WEATHER_API_KEY`, Portless settings, and `DATABASE_PATH`. Basic provider access works without a key.
- No lint script or ESLint configuration is currently present; do not assume installed lint packages provide a working repository check.

## Implementation conventions

- Keep TypeScript strict. Match nearby formatting: most TS/TSX uses two spaces, single quotes, and semicolons. React components use PascalCase; hooks use `use...` names.
- Backend uses ESM with NodeNext resolution: write local imports with `.js` suffixes in TypeScript. Frontend uses bundler resolution and extensionless imports.
- Keep API contracts aligned across backend schema/mapping, route responses, frontend types, and UI. Database properties use camelCase internally; serialized weather fields use snake_case.
- Preserve the snapshot model: listing locations reads SQLite without fetching weather. Creation saves the location and attempts a refresh; a provider failure still returns the saved location with status 201. Explicit refresh failures return 502 and retain the previous snapshot.
- Refresh assembles all provider data before saving. Keep the 60-second feed cache and one retry after a rate-limit response unless the task explicitly changes that behavior.
- Provider feeds have different response shapes. Most use `api-open.data.gov.sg/v2/real-time/api`; the four-day forecast uses `api.data.gov.sg/v1/environment/4-day-weather-forecast`. Preserve nearest-area, reporting-station, and region selection and the declared units.
- Preserve Singapore coordinate validation, duplicate-coordinate handling, and existing HTTP error contracts. Use the Pino logger for backend events and existing `logInteraction` conventions for frontend actions.
- Route location actions through the store and HTTP helpers so pending, error, and selection states remain consistent.
- Apple styling lives in `index.css` and component styles. Additional themes live in `src/themes/`, scoped with `:root[data-theme='...']`. Register themes in `state/theme.tsx` and import styles/fonts in `main.tsx`. Reuse existing CSS variables and `weather-*` hooks; check shared UI changes across themes and mobile layouts.
- The map displays saved locations and supports expansion; adding locations belongs in the existing form flow.

## Validation and local data

- For code changes, run `npm run build` and the relevant backend tests. Run the full backend suite for changes spanning provider, persistence, or API behavior. Documentation-only changes do not require a build or test run.
- Tests live alongside backend code as `*.test.ts`; Vitest runs them in Node with file parallelism disabled. Route tests inject a weather client into `createApp`, disable frontend/request logging, and use a temporary database. Set `DATABASE_PATH` before importing modules that initialize `db.ts`.
- Mock provider fetches in weather tests; keep automated tests independent of live API availability and rate limits. Cover observable behavior and failure cases when changing functionality.
- There is currently no frontend test suite. For UI changes, also verify affected workflows, responsive states, theme appearance, and keyboard interaction in the running app.
- Schema changes need a generated migration. Database initialization also applies migrations automatically. Use an isolated database when validating migrations instead of modifying existing user data.
- `backend/weather.db` and its WAL/SHM files are local user data. `npm run reset` removes the local database; use it only when a reset is requested or explicitly authorized.
- Keep secrets, local `.env` files, databases, logs, `node_modules`, and build output out of commits. Commit schema migrations and intentional dependency lockfile changes with the corresponding source changes.
