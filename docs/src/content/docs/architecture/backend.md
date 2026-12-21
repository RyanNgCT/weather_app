---
title: Backend and weather provider
description: Express boundaries, national feed aggregation, geographic matching, and refresh failures.
---

## Express application

`backend/src/server.ts` exports `createApp`. The application installs request logging and JSON
body parsing, mounts health and frontend-log handlers, then mounts the location router under
`/api`. Frontend serving follows the API routes.

The location router uses an injected `WeatherClient` when supplied; otherwise it constructs one
`SingaporeWeatherClient` using `WEATHER_API_KEY`. The client instance and its feed cache are shared
by requests handled by that router.

Expected provider failures become `WeatherProviderError`. Area lookup and explicit refresh return
**502** with the provider error message. Unexpected errors reach the final Express error handler,
which logs the exception and returns **500** with `{ "detail": "Internal server error" }`.
See the full [HTTP API reference](/docs/reference/api/).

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
| Restart behavior | In-memory cache is lost; SQLite snapshots remain           |

Rejected requests and bodies with a nonzero provider `code` are evicted. Other successful feeds
can remain cached when one feed fails, so the next refresh need only refetch expired or failed
entries. A provider error body returned with HTTP 200 is not treated as an HTTP 429 retry.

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

## Logging

`backend/src/logger.ts` configures Pino with service name `weather-starter`. Outside tests it
writes to stdout and `backend/logs/app.log` by default. `pino-http` records requests; application
events include deletions, duplicate rejections, creation-refresh failures, and unhandled errors.

The frontend posts best-effort interaction events to `/api/logs`, including metadata such as
location IDs and coordinates. Treat logs as potentially location-sensitive; logging is not an
analytics database or a weather-history store.
