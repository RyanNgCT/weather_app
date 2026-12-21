---
title: Backend and weather provider
description: Express boundaries, anonymous sessions, ownership guards, national feed aggregation, logging, and shutdown.
---

## Express application

`backend/src/server.ts` exports `createApp` for tests and starts the server when run directly.
Middleware and routes are registered in this order:

1. Request logging (`pino-http`) unless disabled or running tests.
2. A guard for `/api/locations`: sets `Cache-Control: private, no-store` and rejects cross-origin
   state-changing browser requests with **403** before JSON body parsing.
3. JSON body parsing.
4. `GET /health` and `POST /api/logs`.
5. The API router under `/api`, including shared `/api/forecast-areas` and the visitor-session-
   protected `/api/locations` routes.
6. `/docs` redirect to `/docs/`, static files from `docs/dist` under `/docs`, and a docs-specific
   **404** for missing documentation paths. Missing docs never fall through to the React dashboard.
7. In production, static `frontend/dist` and the React `index.html` fallback; in development, Vite
   middleware.
8. The final error handler, which logs the exception and returns **500** with
   `{ "detail": "Internal server error" }`.

The location router uses an injected `WeatherClient` when supplied; otherwise it constructs one
`SingaporeWeatherClient` using `WEATHER_API_KEY`. The client instance and its feed cache are shared
by requests handled by that router.

Expected provider failures become `WeatherProviderError`. Area lookup and explicit refresh return
**502** with the provider error message. See the full [HTTP API reference](/docs/reference/api/).

## Anonymous sessions and ownership

`backend/src/visitors.ts` implements anonymous browser sessions for location APIs:

- A valid cookie token is hashed with SHA-256 and looked up in `visitors.token_hash`. Only hashes are
  stored. Malformed tokens are rejected, and arbitrary client-supplied identifiers are never
  adopted.
- Missing, malformed, or expired sessions create a new visitor with a 32-byte cryptographic random
  token and set the session cookie. Production uses `__Host-weather-visitor` (`HttpOnly`, `Secure`,
  `SameSite=Lax`, `Path=/`, no `Domain`); local HTTP development uses the non-`Secure`
  `weather-visitor` cookie. Both use a 90-day `Max-Age`.
- Sessions slide on activity: each valid resolution updates `visitors.last_used_at` and refreshes
  the cookie. Expired visitors and their locations are pruned at most once per process hour.
- Session handling is mounted on `/locations` only. `/health`, `/api/logs`, `/api/forecast-areas`,
  and `/docs/` remain shared and do not set cookies.
- Cookies, tokens, and hashes are never logged. Sensitive request headers are redacted.
- Session records are stored in Turso or local SQLite, so sessions survive cold starts and
  redeployments.

`backend/src/sameOrigin.ts` checks non-safe methods (`POST`, `PUT`, `PATCH`, `DELETE`, etc.) for
browser same-origin requests using `Origin`, `Sec-Fetch-Site`, `Host`, and the first
`X-Forwarded-Proto` value. Cross-origin mutations return **403** with
`{ "detail": "Cross-origin request rejected" }`. Non-browser clients that omit `Origin` and
`Sec-Fetch-Site` remain allowed. No permissive CORS middleware is enabled.

Every persistence helper in `backend/src/db.ts` takes the resolved visitor ID and includes it in
the database condition. The router obtains the visitor ID only from the validated session, never
from request parameters or bodies:

- Listing returns only the visitor's locations; legacy rows with `visitor_id IS NULL` are hidden.
- Creation assigns ownership on the server. Duplicate coordinates return **409** only within that
  visitor's list; two visitors can save the same coordinates independently.
- Read, refresh, update, and delete filter by both location ID and visitor ID. Another visitor's
  location behaves like a missing location (**404**).
- Refresh checks ownership before calling the weather provider, so an unauthorized refresh does not
  spend provider requests. The final write also includes the ownership condition.
- Visitor-specific location responses send `Cache-Control: private, no-store`.

Expected API errors keep the shape `{ detail: string }`. The full contract is in the
[HTTP API reference](/docs/reference/api/).

## Provider feeds

A cold snapshot refresh uses **11 national feed URLs**, requested concurrently. The air-quality
helper requests PSI and PM2.5 separately.

The first ten endpoints below use `https://api-open.data.gov.sg/v2/real-time/api/`.

| Endpoint                  | Snapshot contribution                                  |
| ------------------------- | ------------------------------------------------------ |
| `two-hr-forecast`         | Area condition, source timestamp, validity text        |
| `air-temperature`         | Temperature in °C                                      |
| `relative-humidity`       | Humidity percentage                                    |
| `rainfall`                | Rainfall in mm                                         |
| `wind-speed`              | Wind speed in knots                                    |
| `wind-direction`          | Wind direction in degrees                              |
| `uv`                      | Nationwide UV index                                    |
| `psi`                     | Nearest region's 24-hour PSI and region metadata       |
| `pm25`                    | Same region's one-hour PM2.5                           |
| `twenty-four-hr-forecast` | General low/high temperatures and regional period text |

The final feed is
`https://api.data.gov.sg/v1/environment/4-day-weather-forecast`, which supplies daily outlooks and
temperature ranges. It uses a different host and a top-level `items` response shape; it is not a
v2 route.

The two-hour parser accepts either `data.area_metadata` / `data.items` or their top-level
equivalents. The other v2 parsers use each feed's `data` structure. All parsers are implemented in
`backend/src/weather.ts`.

## Geographic matching

- **Two-hour forecast:** choose the nearest area label point by squared latitude/longitude
  distance. If that area has no matching forecast or no usable area is found, use the first
  forecast entry. Missing forecast items or an empty forecast list are errors.
- **Station metrics:** independently choose the nearest station that actually reported a numeric
  value in the first readings entry. Temperature, rainfall, humidity, and wind can therefore come
  from different stations.
- **Air quality:** find the nearest region from PSI metadata, then use that region's PSI and PM2.5
  values.
- **24-hour periods:** choose the nearest of five built-in region points—north, south, east, west,
  central. Missing regional period text falls back to central.
- **UV and four-day outlook:** use nationwide data, without per-location matching.

`getForecastAreas` uses the two-hour metadata to return nonblank names and finite coordinates
inside the supported bounds. It accepts numeric coordinate strings from the provider. No usable
areas is a lookup error, and the unusable feed response is evicted so a retry can refetch it.

Browser geolocation has its own great-circle area ranking in `frontend/src/location.ts`; it is
separate from the backend's squared-distance matching.

## Caching, timeouts, and retries

| Behavior         | Default                                                    |
| ---------------- | ---------------------------------------------------------- |
| Cache scope      | In-memory map on the weather-client instance, keyed by URL |
| Cache lifetime   | 60 seconds from request initiation                         |
| Concurrent calls | Share the cached in-flight promise for each URL            |
| Request timeout  | 8 seconds per HTTP attempt                                 |
| Rate-limit retry | One retry after 10 seconds, only for HTTP 429              |
| Restart behavior | In-memory cache is lost; database snapshots remain         |

Feed caching and rate-limit retry coordination are per container instance. Rejected requests and
bodies with a nonzero provider `code` are evicted. Other successful feeds can remain cached when one
feed fails, so the next refresh need only refetch expired or failed entries. A provider error body
returned with HTTP 200 is not treated as an HTTP 429 retry.

The client sends `Accept: application/json`, a default educational-project user agent, and
`x-api-key` when configured. HTTP 401/403 reports an API-key rejection; transport, timeout, and
JSON-decoding failures become **Unable to reach weather provider**.

`baseUrl`, `timeoutMs`, `cacheTtlMs`, `rateLimitRetryMs`, and `userAgent` are constructor options,
not environment-variable settings. The four-day host remains fixed even when `baseUrl` is
overridden.

## Missing data versus failed refresh

A successfully returned but empty metric feed can produce `null` values; empty extended forecast
feeds can produce empty arrays. Genuine numeric zero is preserved. This differs from a network,
HTTP, or provider-code error, which rejects the refresh rather than replacing old values with
partial results.

`getCurrentWeather` assembles the snapshot before `updateWeather` writes it. If it fails, explicit
refresh keeps the prior snapshot. Creation has already inserted its placeholder and keeps that
new location when the failure is a `WeatherProviderError`.

`observed_at` comes from the **two-hour** update timestamp, falling back to that feed's timestamp.
Metric helper timestamps are not persisted individually. A saved snapshot combines feeds with
different update schedules; it is not a synchronized observation at one instant.

## Database initialization and shutdown

`backend/src/db.ts` resolves the database configuration through `backend/src/dbConfig.ts` and
creates the matching adapter through `backend/src/dbAdapter.ts`: local SQLite by default, or Turso
when both `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are set. In development and tests, pending
migrations from `backend/drizzle` are applied at startup. When `NODE_ENV=production`, startup runs
read-only `verifySchema` instead: it checks the bundled migration journal against
`__drizzle_migrations` and verifies the expected tables, columns, unique indexes, and absence of the
obsolete global coordinate index. A missing, pending, or drifted schema fails startup with a clear
hint to run the explicit migration command. The production server does not auto-migrate.

On `SIGTERM` or `SIGINT`, `backend/src/shutdown.ts` stops accepting connections, drains in-flight
requests, closes idle keep-alive sockets, closes the database adapter, and exits. A hung connection
triggers a single forced exit after 10 seconds. Repeated signals during shutdown are ignored, and
the `npm start` wrapper forwards signals to the compiled server. See
[Deployment and operations](/docs/deployment/) for migration execution, container packaging, and
rollback.

## Logging

`backend/src/logger.ts` configures Pino with service name `weather-starter` and redacts `cookie`,
`authorization`, `x-api-key`, and `set-cookie` headers. Outside tests it writes to stdout and an
optional file: `LOG_FILE_PATH` when set, otherwise `/tmp/weather-app.log` in production and
`backend/logs/app.log` locally. File logging is best-effort; stdout remains the primary container
log stream. Log destinations are synchronous so shutdown lines are not lost. `pino-http` records
requests; application events include deletions, duplicate rejections, creation-refresh failures,
and unhandled errors.

The frontend posts best-effort interaction events to `/api/logs`, including metadata such as
location IDs and coordinates. Treat logs as potentially location-sensitive; logging is not an
analytics database or a weather-history store. Session tokens and their hashes are never logged.
