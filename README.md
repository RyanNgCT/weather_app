# Weather Starter

A minimal TypeScript weather app starter project for agentic coding.

The app tracks Singapore locations and stores the latest weather snapshot for each one. It uses a Node/Express backend, a React/Vite frontend, Astro/Starlight documentation, and Portless for a stable local `.localhost` URL. Hosted deployments run one Vercel Container serving the app, API, and docs against Turso, with anonymous per-browser saved-location lists.

## Tech Stack

| Layer        | Tools                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------ |
| Backend      | Node.js, TypeScript, Express                                                               |
| Frontend     | React 18, Vite, Tailwind CSS, Leaflet / React Leaflet                                      |
| Docs         | Astro 7 / Starlight with `astro-mermaid`, served at `/docs/`                               |
| Dev URL      | Portless named `.localhost` URLs                                                           |
| External API | Singapore data.gov.sg (`api-open.data.gov.sg`)                                             |
| Persistence  | Turso (`@libsql/client`) when hosted, or local SQLite (`node:sqlite`), through Drizzle ORM |
| Sessions     | Anonymous per-browser HttpOnly cookie; only token hashes stored in the database            |
| Hosting      | One Vercel Container (`vercel.json`: `framework: container`, region `sin1`)                |

## Architecture

```mermaid
flowchart LR
    A["Browser<br/>dashboard at / and docs at /docs/"] -->|"Same-origin /api/* + session cookie"| B["Express app in one container"]
    B --> C["React dashboard<br/>(frontend/dist)"]
    B --> D["Astro docs<br/>(docs/dist) at /docs/"]
    B --> E[("Turso (hosted)<br/>or local SQLite (dev)")]
    B -->|External API| F["data.gov.sg API<br/>api-open.data.gov.sg"]
```

The backend, frontend, and docs are served as one Node process. Express serves `/api/*`, `/health`, the built React app at `/`, and the built docs at `/docs/` (with `/docs` redirecting to `/docs/`). The frontend uses relative `/api` requests, so there is no frontend/backend port configuration or CORS setup.

Location APIs issue an anonymous visitor session cookie automatically. Each visitor sees only its own saved locations, and sessions live in the database so lists survive cold starts and redeployments. There are no accounts, cross-device sync, or recovery; clearing cookies starts a new anonymous list. See [Deployment and operations](docs/src/content/docs/deployment.md) for the architecture, migration, rollback, and limitations details.

## Quick Start

Install dependencies:

```bash
npm install
```

Start the app:

```bash
npm run dev
```

This project runs Portless on an unprivileged local proxy port by default, so no sudo or certificate trust prompt is required. After startup, open the URL printed by Portless, normally:

```text
http://weather-starter.localhost:1355
```

Local development uses SQLite at `backend/weather.db` by default and applies pending migrations automatically. To run the separate documentation dev server while authoring docs:

```bash
npm run docs      # normally http://localhost:4321/docs/
```

## Useful Commands

```bash
npm run dev              # Start Express + Vite through Portless
npm run build            # Build frontend and compile backend TypeScript
npm run docs:build       # Build Astro/Starlight docs into docs/dist
npm run docs             # Start the Astro docs dev server under /docs
npm run docs:preview     # Preview the built docs
npm run format           # Format frontend, backend, and project files with Prettier
npm run lint             # Lint React, TypeScript, and project scripts with ESLint
npm run start            # Run the compiled production server (app, API, /docs/)
npm test                 # Run backend API tests
npm run test:watch       # Run backend API tests in watch mode
npm run doctor           # Verify /health and /api/locations
npm run reset            # Destructive: remove the local SQLite database
npm run db:generate      # Generate Drizzle migrations after schema changes
npm run db:migrate       # Apply migrations to the selected database (local SQLite by default, Turso if configured)
npm run db:migrate:hosted # Apply migrations to Turso only; never silently falls back
npm run db:claim-legacy  # Explicitly claim listed legacy visitor_id IS NULL rows for an existing visitor
```

Prettier handles formatting; ESLint handles linting. Both use shared root configuration.
Run `npm run build` separately for TypeScript type checking; `npm run docs:build` is separate too. CI runs lint, tests, the app build, and the docs build.

## API

| Method   | Endpoint                     | Description                                                                   |
| -------- | ---------------------------- | ----------------------------------------------------------------------------- |
| `GET`    | `/health`                    | Health check (no session cookie)                                              |
| `GET`    | `/api/locations`             | List the current visitor's locations                                          |
| `POST`   | `/api/locations`             | Create a location for the current visitor                                     |
| `GET`    | `/api/locations/:id`         | Get one of the visitor's locations (404 if missing or owned by another)       |
| `POST`   | `/api/locations/:id/refresh` | Refresh weather for one of the visitor's locations                            |
| `DELETE` | `/api/locations/:id`         | Delete one of the visitor's locations (204, or 404 if missing/not owned)      |
| `GET`    | `/api/forecast-areas`        | List usable forecast areas from the two-hour feed (shared, no session cookie) |
| `POST`   | `/api/logs`                  | Record a frontend interaction event (204, no session cookie)                  |
| `GET`    | `/docs/`                     | Built Astro documentation (`/docs` redirects to `/docs/`)                     |

Location endpoints (`/api/locations` and `/api/locations/*`) automatically create and refresh an anonymous HttpOnly visitor session cookie. Visitor-specific responses send `Cache-Control: private, no-store`; cross-origin browser mutations return `403` with `{ "detail": "Cross-origin request rejected" }`. Duplicate coordinates return `409` only within the same visitor's list. See the [HTTP API reference](docs/src/content/docs/reference/api.md) for session cookie attributes, the 90-day sliding expiry, and error shapes.

Create, refresh, and delete examples with a cookie jar so requests share one anonymous visitor session (keep `cookies.txt` private; each jar is a separate visitor):

```bash
base=http://weather-starter.localhost:1355
curl -s -c cookies.txt -b cookies.txt -X POST "$base/api/locations" \
  -H "Content-Type: application/json" \
  -d '{"latitude": 1.35, "longitude": 103.85}'

curl -s -c cookies.txt -b cookies.txt -X POST "$base/api/locations/1/refresh"

curl -s -i -c cookies.txt -b cookies.txt -X DELETE "$base/api/locations/1"
```

## Data Flow

The app stores the latest weather snapshot for each location in Turso (hosted) or local SQLite (development). Each row is owned by the anonymous visitor that created it; legacy rows with `visitor_id IS NULL` are preserved but hidden from visitors.

- **Add:** Save the coordinates for the current visitor and attempt an initial refresh. If the provider fails, the location remains saved as "Not refreshed."
- **View:** Read the visitor's saved snapshots without fetching new weather. Another visitor's location IDs behave as missing (404).
- **Refresh:** Combine data.gov.sg forecasts and readings, then replace the saved snapshot. Failed refreshes preserve existing data. Ownership is checked before provider calls.
- **Duplicates:** Exact coordinates are unique per visitor, so two visitors can save Bishan independently while a duplicate within one list returns 409.

Feed responses are cached in process memory for 60 seconds and reused across locations on that instance. Rate limits can delay refreshes. Saved snapshots survive restarts because they are in the database; the feed cache does not.

See [backend documentation](docs/src/content/docs/architecture/backend.md) for feed details, matching rules, and retries.

## Configuration, Deployment, and Operations

- **Environment:** `.env.example` lists local options (`WEATHER_API_KEY`, Portless settings, and optional `DATABASE_PATH`); copy it to `.env` and never commit `.env` or real credentials. Add hosting variables when needed: `NODE_ENV=production`, `PORT=3000`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `DATABASE_REQUIRE_REMOTE=true`, `LOG_FILE_PATH=/tmp/weather-app.log`, optional `WEATHER_API_KEY`, and local `DATABASE_PATH`. Database selection rules: neither Turso variable -> local SQLite; both -> Turso; only one set fails; `DATABASE_REQUIRE_REMOTE=true` without Turso fails; `NODE_ENV=test` with hosted credentials fails. Never give preview deployments production Turso credentials.
- **Migrations:** `npm run db:generate` creates migrations; `npm run db:migrate` applies them to the selected adapter (local SQLite by default, Turso when configured); `npm run db:migrate:hosted` requires Turso and never falls back. Production container startup verifies the expected schema and does **not** auto-migrate; local dev/test startup does. Migrations are bundled in the image but never run during Docker builds. Run the hosted migration once before deploying schema-dependent code (`npm run db:migrate:hosted` from CI/checkout with env, or `node backend/dist/migrate.js --hosted` inside the image/build output).
- **Legacy rows:** existing local rows are not auto-imported; starting production empty is simplest. To assign specific preserved `visitor_id IS NULL` rows, use `npm run db:claim-legacy -- --visitor-id <id> --location-ids 1,2 [--dry-run] [--hosted]`, or provide the visitor token through `WEATHER_VISITOR_TOKEN` instead of putting secrets in shell history. Claims are transactional, only touch explicitly listed legacy rows for an existing visitor, and roll back on conflicts.
- **Deployment:** owner authorization is required. Create a Vercel project connected to `RyanNgCT/weather_app` with the repository root as Root Directory and the Container framework preset (`vercel.json`: `framework: container`, region `sin1`). Use a production Turso database and a separate preview Turso database if previews are enabled. Set production environment variables in Vercel project settings, run the hosted migration once before deploy, and validate a protected preview first (two browser profiles isolation, duplicate Bishan per visitor, persistence across redeploy/cold start, cookie clearing, docs/nested/search/assets, Docs nav, geolocation/delete/refresh/snapshot regression, keyboard/mobile/themes). Vercel Git auto-deploy does not wait for independent CI; if CI owns production deploy with migrations, disable competing automatic Vercel Git production deployments. The Astro `site` URL remains unset in `docs/astro.config.mjs` until a production URL is chosen.
- **Rollback:** use Vercel instant rollback for app code and keep the old deployment until validated. Migrations are forward-only/additive: back up/dump Turso before applying migrations, roll back app code if the schema remains backward-compatible, or restore the backup into a new database and repoint `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN`. Do not delete or reset existing `backend/weather.db*` files.
- **Limitations:** one shared deployment with per-visitor isolated data; no accounts, cross-device sync, or recovery; cold starts are possible when containers scale down; feed caching and rate-limit coordination are per instance; add abuse/rate controls before wide public promotion.

Full procedures, the protected-preview checklist, and the runtime log/shutdown details are in the [Deployment and operations guide](docs/src/content/docs/deployment.md) (published at `/docs/deployment/`).

## Project Structure

```text
weather-starter/
├── backend/
│   ├── drizzle/                       # Generated Drizzle SQL migrations and metadata
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── server.ts                  # Express app, API/docs/health routing, Vite/prod serving
│       ├── db.ts                      # Selected adapter, ownership-scoped persistence helpers
│       ├── dbConfig.ts                # Local SQLite / Turso configuration validation
│       ├── dbAdapter.ts               # Local SQLite and Turso adapters, migration runner
│       ├── schemaVerification.ts      # Read-only production schema verification
│       ├── migrate.ts                 # Explicit migration CLI (including --hosted)
│       ├── claimLegacy.ts             # Explicit legacy-row ownership claim CLI
│       ├── visitors.ts                # Anonymous sessions, cookies, expiry, pruning
│       ├── sameOrigin.ts              # Same-origin mutation checks
│       ├── logger.ts                  # Redacted Pino logger (stdout/file)
│       ├── shutdown.ts                # Graceful SIGTERM/SIGINT shutdown
│       ├── schema.ts                  # Drizzle table definitions
│       ├── weather.ts                 # Singapore weather API client
│       └── routes/
│           ├── locations.ts           # Visitor-scoped location endpoints
│           └── locations.test.ts      # Location API tests
├── docs/
│   ├── astro.config.mjs               # Starlight config, /docs base, sidebar
│   ├── agents/                        # Contributor guidance (not published)
│   └── src/content/docs/              # Published documentation pages
├── frontend/
│   ├── index.html
│   ├── package.json
│   ├── postcss.config.js
│   ├── tailwind.config.js
│   ├── vite.config.ts
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── api.ts
│       ├── state/
│       ├── components/                # Includes header Docs link beside ThemeSelector
│       └── index.css
├── scripts/
│   ├── dev.mjs
│   ├── start.mjs
│   ├── doctor.mjs
│   └── reset.mjs
├── .github/workflows/ci.yaml          # Lint, tests, app build, docs build matrix
├── .env.example                       # Local environment example (API key, Portless, DATABASE_PATH)
├── Dockerfile                         # Multi-stage Node 24 app + docs + migrations image
├── vercel.json                        # Container framework, region sin1
├── package.json
└── package-lock.json
```

## External API Reference

Endpoints are on `https://api-open.data.gov.sg` except the four-day forecast, which uses `https://api.data.gov.sg`. No API key is required for basic usage, but you may hit rate limits during heavy development.

| Endpoint                                        | Docs                                                                                        | Notes                                                                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v2/real-time/api/two-hr-forecast`         | [2-hour Forecast](https://data.gov.sg/datasets/d_3f9e064e25005b0e42969944ccaf2e7a/view)     | Used by this app. Response includes `area_metadata` and area forecasts.                                                                                                |
| `GET /v2/real-time/api/air-temperature`         | [Realtime Weather Readings](https://data.gov.sg/collections/realtime-weather-readings/view) | Used by this app. Temperature in Celsius from weather stations.                                                                                                        |
| `GET /v2/real-time/api/relative-humidity`       | [Realtime Weather Readings](https://data.gov.sg/collections/realtime-weather-readings/view) | Used by this app. Humidity percentage from weather stations.                                                                                                           |
| `GET /v2/real-time/api/rainfall`                | [Realtime Weather Readings](https://data.gov.sg/collections/realtime-weather-readings/view) | Used by this app. Rainfall in mm (5-minute total) from rainfall stations.                                                                                              |
| `GET /v2/real-time/api/wind-speed`              | [Realtime Weather Readings](https://data.gov.sg/collections/realtime-weather-readings/view) | Used by this app. Wind speed in knots from weather stations.                                                                                                           |
| `GET /v2/real-time/api/wind-direction`          | [Realtime Weather Readings](https://data.gov.sg/collections/realtime-weather-readings/view) | Used by this app. Wind direction in degrees from weather stations.                                                                                                     |
| `GET /v2/real-time/api/uv`                      | [UV Index](https://data.gov.sg/collections/uv-index/view)                                   | Used by this app. Latest hourly nationwide UV index (not per location).                                                                                                |
| `GET /v2/real-time/api/psi`                     | [Pollutant Standards Index](https://data.gov.sg/collections/pollutant-standards-index/view) | Used by this app. `psi_twenty_four_hourly` per region (north, south, east, west, central).                                                                             |
| `GET /v2/real-time/api/pm25`                    | [PM2.5](https://data.gov.sg/collections/pm25/view)                                          | Used by this app. `pm25_one_hourly` per region, in ug/m3.                                                                                                              |
| `GET /v2/real-time/api/twenty-four-hr-forecast` | [Weather Forecast](https://data.gov.sg/collections/weather-forecast/view)                   | Used by this app. 24-hour forecast: today's low/high and per-region text for each time period.                                                                         |
| `GET /v1/environment/4-day-weather-forecast`    | [Weather Forecast](https://data.gov.sg/collections/weather-forecast/view)                   | Used by this app, on `api.data.gov.sg`. 4-day outlook with temperature ranges and forecast text. There is no `4-day-weather-forecast` route on the v2 `api-open` host. |

Optional API key:

```bash
export WEATHER_API_KEY=your_api_key_here
npm run dev
```

## Feature Tasks

These tasks are ordered from easiest to hardest. Each one builds on the existing codebase and introduces new concepts progressively. File names may differ by implementation, but the product behavior should stay the same. Tasks marked **implemented** are already present in this repository; the remaining tasks are still open.

### 1. Delete a location (implemented)

Add a `DELETE /api/locations/:id` endpoint and a delete button to each card in `SidebarCard.tsx`.

| Layer    | What to do                              |
| -------- | --------------------------------------- |
| Backend  | New DELETE endpoint for saved locations |
| Frontend | Delete button in `SidebarCard.tsx`      |

### 2. Geolocation + auto-detect (implemented)

Add a "Use my location" button that detects the user's position, finds the nearest Singapore forecast area, and adds it automatically. Works on local development origins; if you need HTTPS, run Portless with `PORTLESS_HTTPS=1`.

| Layer    | What to do                                                                          |
| -------- | ----------------------------------------------------------------------------------- |
| Backend  | No changes needed if nearest-area matching already exists                           |
| Frontend | New button in `AddLocationForm.tsx` using the Geolocation API. Auto-refresh on add. |

### 3. Singapore area picker (implemented)

Replace the manual lat/lon inputs with a searchable dropdown. The 2-hour forecast response includes `area_metadata` with area names and coordinates.

| Layer        | What to do                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------- |
| Backend      | Expose forecast areas from the weather API if the frontend cannot already access them       |
| Frontend     | Replace lat/lon fields with a searchable select/autocomplete populated from `area_metadata` |
| External API | `GET /v2/real-time/api/two-hr-forecast` -> `area_metadata` array                            |

### 4. Current conditions detail (implemented)

Show temperature, humidity, and rainfall alongside the forecast condition. These endpoints share the same general station-reading pattern with coordinates.

| Layer        | What to do                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------- |
| Backend      | Add weather API service calls and persist the extra current-condition fields                                         |
| Frontend     | Redesign location cards to show current temp prominently, with humidity and rainfall as secondary details            |
| External API | `GET /v2/real-time/api/air-temperature`, `GET /v2/real-time/api/relative-humidity`, `GET /v2/real-time/api/rainfall` |

### 5. Hourly and multi-day forecast (implemented)

Add a scrollable hourly timeline and a 4-day daily forecast below each location's current conditions. The 24-hour endpoint returns periods by region. The 4-day endpoint returns daily high/low temperature ranges and outlook text. The app uses the v2 `twenty-four-hr-forecast` endpoint for the regional periods and the v1 `4-day-weather-forecast` endpoint on `api.data.gov.sg` for the daily outlook; both have different response shapes from the 2-hour API. Forecasts are included in each location's `weather` snapshot; there is no separate `/forecast` endpoint.

| Layer        | What to do                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| Backend      | Include forecast data in the refresh snapshot (no separate forecast endpoint)                                         |
| Frontend     | Horizontally scrollable hourly row plus vertical daily list, each showing condition text/icons and temperature ranges |
| External API | `GET /v2/real-time/api/twenty-four-hr-forecast`, `GET /v1/environment/4-day-weather-forecast`                         |

### 6. Wind and atmospheric readings (implemented)

Add a wind and atmosphere section showing wind speed and direction. Display wind as a compass arrow or animated indicator.

| Layer        | What to do                                                                      |
| ------------ | ------------------------------------------------------------------------------- |
| Backend      | Add weather API service methods and either extend refresh or add a new endpoint |
| Frontend     | New `WindCompass` or similar component showing direction and speed visually     |
| External API | `GET /v2/real-time/api/wind-speed`, `GET /v2/real-time/api/wind-direction`      |

### 7. UI overhaul and theming (implemented)

Redesign the app layout and styling. Use polished weather condition cards, meaningful icons, responsive layout, and smooth interaction states. Aim for a modern weather dashboard that still keeps the app's existing workflows obvious.

Add a map card to the dashboard as part of the themed dashboard experience. Show all saved locations as pins with small weather labels above them. The card can expand into a full-screen map view, but users should continue adding locations through the existing add-location flow rather than creating pins directly from the map.

| Layer        | What to do                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend      | No changes needed                                                                                                                                                               |
| Frontend     | Restyle existing components with Tailwind. Add weather icons, condition-based accents, better mobile states, and a map card using Leaflet/React Leaflet or another map library. |
| NPM packages | `leaflet`, `react-leaflet` or equivalent                                                                                                                                        |

### 8. Location detail page with charts (not implemented)

Add a detail view for each location. Show historical readings over time as line charts for temperature, rainfall, and humidity. Requires storing each refresh as a separate reading instead of overwriting the latest snapshot.

| Layer        | What to do                                                                                |
| ------------ | ----------------------------------------------------------------------------------------- |
| Backend      | Add a readings/history model and endpoint for time-series data                            |
| Frontend     | New detail page/route with charts using Recharts, Chart.ts, or a similar charting library |
| NPM packages | `react-router-dom`, `recharts` or equivalent                                              |

### 9. Multi-location management (not implemented)

Support reordering locations, setting a default/primary location, and swiping between locations on mobile. The primary location shows first on launch.

| Layer    | What to do                                                                    |
| -------- | ----------------------------------------------------------------------------- |
| Backend  | Add persisted sort/default metadata and endpoint(s) to update it              |
| Frontend | Drag-and-drop or manual up/down controls. Swipeable location cards on mobile. |
