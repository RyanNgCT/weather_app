# Backend and API behavior

Read when changing routes, sessions, weather-provider integration, logging, or snapshot behavior.

## Entry points

- `backend/src/server.ts` exports `createApp` and starts the production server on `0.0.0.0:PORT`. It serves `/health`, `/api/*`, `/docs` and `/docs/*` (redirect, static docs, docs-specific 404), then Vite middleware in development or `frontend/dist` with an `index.html` fallback in production. Register routes in that order; missing docs must not fall through to the dashboard.
- `backend/src/routes/locations.ts` handles visitor-scoped location CRUD and refresh. `backend/src/weather.ts` owns provider requests, parsing, caching, and geographic matching. Persistence is covered in [database guidance](database.md).
- `backend/src/visitors.ts` owns anonymous session cookies, token hashing, sliding 90-day expiry, and expired-visitor pruning. `backend/src/sameOrigin.ts` owns mutation origin checks. `backend/src/shutdown.ts` handles `SIGTERM`/`SIGINT`; keep graceful shutdown working with any new resources.
- Use the existing Pino logger for backend events. Never log cookies, session tokens, hashes, authorization headers, API keys, or `set-cookie`. Keep redaction paths in `backend/src/logger.ts`.

## Sessions, ownership, and guards

- Location APIs are the only routes that use sessions. A missing, malformed, or expired cookie creates a new visitor; `request.visitorId` comes only from the validated session, never from request params or bodies.
- Production cookie: `__Host-weather-visitor` with `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`; local HTTP dev uses non-`Secure` `weather-visitor`. Store only SHA-256 token hashes in `visitors`.
- Apply `Cache-Control: private, no-store` to visitor-specific location responses. Same-origin checks run for state-changing methods and reject cross-origin browser requests with 403 `{ detail: "Cross-origin request rejected" }`; do not add permissive CORS.
- Persistence helpers require `visitorId` and include it in every read/update/delete condition. Another visitor's location must behave as missing (404). Check ownership before spending weather-provider calls. Legacy `visitor_id IS NULL` rows must stay hidden from visitors.
- Wait for initial session/list loading in the frontend before creation; do not add alternate session issuance paths.

## Location and snapshot contracts

- Listing locations reads the visitor's rows without fetching weather.
- Creation saves the location for the resolved visitor, then attempts a refresh. A `WeatherProviderError` during that refresh still returns the saved location with status 201.
- Explicit refresh returns 502 for provider failures and retains the previous snapshot. Assemble all provider data before saving an updated snapshot.
- Location creation accepts Singapore coordinates only: latitude 1.1-1.5 and longitude 103.6-104.1. Duplicate coordinates return 409 within one visitor's list; invalid coordinates return 422.
- Retain the error-response shape `{ detail: string }`. Deletion returns 204 on success and 404 for missing, unowned, or malformed IDs.
- `/health`, `/api/forecast-areas`, `/api/logs`, and docs stay shared and session-free.

## Weather-provider integration

- Feed responses are cached for 60 seconds. A rate-limit response is retried once after 10 seconds.
- Most feeds use `api-open.data.gov.sg/v2/real-time/api`; the four-day forecast uses `api.data.gov.sg/v1/environment/4-day-weather-forecast`. Parse their different response shapes separately.
- Match forecasts to the nearest area, station readings to the nearest station that reported a value, and regional readings to the nearest region.
- Keep snapshot units explicit: temperature in Celsius, humidity in percent, rainfall in millimetres, wind speed in knots, and wind direction in degrees.
- Use [backend testing patterns](testing.md) when changing these contracts.

## Startup, schema, and logging

- `backend/src/db.ts` selects the adapter via `dbConfig.ts`. Development/test startup auto-applies migrations; `NODE_ENV=production` runs read-only schema verification and must fail clearly on missing/pending/drifted schemas without auto-migrating. Explicit migration and legacy-claim CLIs live in `backend/src/migrate.ts` and `backend/src/claimLegacy.ts`.
- Logs go to stdout plus `LOG_FILE_PATH` (production default `/tmp/weather-app.log`; local default `backend/logs/app.log`), best-effort. Keep log destinations synchronous so shutdown logs flush.
