---
title: HTTP API
description: Weather Starter endpoints, anonymous sessions, JSON contracts, validation, and error semantics.
---

The application serves these routes on the same origin as its frontend and documentation. In
development the base URL is normally `http://weather-starter.localhost:1355`. Direct production
startup (`npm start` or the container) listens on `0.0.0.0:3000` by default, configurable with
`PORT`, and is reachable locally at `http://127.0.0.1:3000`. In the deployed container, the same
Express app also serves the dashboard at `/` and the documentation at `/docs/`.

Send JSON bodies with `Content-Type: application/json`. There are no accounts or API keys for
clients, but location APIs use an anonymous visitor session cookie. Use IDs returned by the API;
the examples below use `1` only as an illustration.

## Anonymous visitor sessions

Every `/api/locations` request resolves an anonymous per-browser visitor:

- **Automatic session issue.** A request without a valid session cookie creates a new visitor,
  stores only the SHA-256 hash of a random token in the `visitors` table, and sets the session
  cookie. The visitor then sees only its own saved locations. Clearing cookies starts a new
  anonymous list.
- **Cookie names and attributes.** In production (`NODE_ENV=production`) the cookie is
  `__Host-weather-visitor` with `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`
  attribute, and a 90-day `Max-Age`. Local HTTP development uses the non-`Secure` `weather-visitor`
  cookie with the same other attributes.
- **Sliding expiry.** The session lasts 90 days from the last valid use. Each valid request updates
  the visitor's `last_used_at` and refreshes the cookie. Expired or malformed cookies are treated as
  absent and start a new visitor; they never grant access to another list.
- **Database-backed.** Sessions are stored in Turso or local SQLite, not container memory, so a
  browser keeps its list across cold starts and redeployments while its session is valid.
- **Ownership.** Listing, reading, refreshing, updating, and deleting scope database conditions to
  the resolved visitor ID. Another visitor's location ID behaves like a missing location and returns
  **404**. Duplicate coordinates return **409** only within the same visitor's list.
- **Legacy rows.** Pre-existing rows with `visitor_id IS NULL` are preserved but hidden from every
  visitor. They are never assigned automatically; see
  [Claim legacy rows](/docs/deployment/#claim-legacy-rows).

**Scope and headers.** Session cookies are read and set only under `/api/locations/*`. `GET /health`,
`POST /api/logs`, `GET /api/forecast-areas`, and `/docs/` do not create or refresh sessions.

Visitor-specific location responses include `Cache-Control: private, no-store`. State-changing
location requests (`POST`, `PUT`, `PATCH`, `DELETE`, etc.) are checked for same-origin browser
requests using `Origin`, `Sec-Fetch-Site`, `Host`, and the first `X-Forwarded-Proto` value.
Cross-origin mutations return **403** with `{ "detail": "Cross-origin request rejected" }`. No
permissive CORS is enabled. Non-browser clients that omit `Origin` and `Sec-Fetch-Site` remain
allowed.

## Endpoints

| Method   | Path                         | Success | Result                      |
| -------- | ---------------------------- | ------- | --------------------------- |
| `GET`    | `/health`                    | 200     | Health object               |
| `GET`    | `/api/locations`             | 200     | `{ locations: Location[] }` |
| `POST`   | `/api/locations`             | 201     | A saved `Location`          |
| `GET`    | `/api/locations/:id`         | 200     | A saved `Location`          |
| `POST`   | `/api/locations/:id/refresh` | 200     | Updated `Location`          |
| `DELETE` | `/api/locations/:id`         | 204     | No body                     |
| `GET`    | `/api/forecast-areas`        | 200     | `{ areas: ForecastArea[] }` |
| `POST`   | `/api/logs`                  | 204     | No body                     |

There is no update-coordinate route or separate `/forecast` route. Forecasts are nested inside
each location's `weather` object.

## Location response

Create, read-one, and refresh return a location directly, without a `location` wrapper.
List wraps the same objects in `locations`.

This example shows the exact initial placeholder shape retained when creation succeeds but its
weather-provider request fails:

```json
{
  "id": 1,
  "latitude": 1.35,
  "longitude": 103.85,
  "created_at": "2026-12-21T02:00:00",
  "weather": {
    "condition": "Not refreshed",
    "observed_at": null,
    "source": "not-refreshed",
    "area": null,
    "valid_period_text": null,
    "temperature_c": null,
    "humidity_percent": null,
    "rainfall_mm": null,
    "wind_speed_knots": null,
    "wind_direction_degrees": null,
    "forecast_low_c": null,
    "forecast_high_c": null,
    "uv_index": null,
    "psi_twenty_four_hourly": null,
    "pm25_one_hourly": null,
    "air_quality_region": null,
    "forecast_periods": [],
    "daily_forecast": []
  }
}
```

The ID and timestamp above are illustrative. See [Data model](/docs/reference/data-model/) for every
snapshot field, units, nullability, and timestamp limitations.

## Read health

`GET /health` returns:

```json
{ "status": "healthy" }
```

It does not contact the weather provider, perform a fresh database query, or set a session cookie.

## List locations

`GET /api/locations` reads the current visitor's saved snapshots without refreshing them. Records
are sorted by `created_at` descending, then ID descending. A first request sets the visitor cookie.
Legacy rows with no visitor owner are never included.

An empty store returns:

```json
{ "locations": [] }
```

## Create a location

`POST /api/locations` accepts:

```json
{ "latitude": 1.35, "longitude": 103.85 }
```

The handler converts both values with `Number()`. Clients should send finite JSON numbers.
Latitude must be within **1.1–1.5** and longitude within **103.6–104.1**, inclusive.

- **201:** insert the coordinate for the current visitor and attempt an initial weather refresh.
- **201 after `WeatherProviderError`:** keep and return the new placeholder location.
- **403:** the browser request came from another origin.
- **409:** an exact latitude/longitude pair is already saved by the current visitor.
- **422:** coordinates are missing, nonnumeric, or outside the supported bounds.
- **500:** an unexpected error; because insertion precedes the weather call, the location may
  already have been saved. List locations before retrying blindly.

The saved coordinates do not change to the matched forecast area's label point. Only the browser's
**Use my location** flow deliberately submits an area's coordinates. Another visitor can save the
same coordinates independently.

## Read one location

`GET /api/locations/:id` returns the visitor's saved location and snapshot without contacting the
provider. A missing location or one owned by another visitor returns **404** with
`Location not found`.

## Refresh a location

`POST /api/locations/:id/refresh` requires no body. It resolves the current visitor, finds the
location owned by that visitor, obtains a complete snapshot, writes it, and returns the updated
location. Ownership is checked before any weather-provider request, so another visitor's ID does
not spend provider calls.

- **403:** the browser request came from another origin.
- **404:** no location exists for the ID in the current visitor's list.
- **502:** provider retrieval or forecast parsing failed; previous weather is preserved.
- **500:** unexpected internal failure.

The provider client can reuse national feed data for 60 seconds. Refresh does not guarantee a
new upstream observation or bypass the cache.

## Delete a location

`DELETE /api/locations/:id` returns **204** with an empty body when the visitor's record is removed.
It returns **404** with `Location not found` for missing records, records owned by another visitor,
repeated deletions, or malformed IDs, and **403** for a cross-origin browser request.

Deletion accepts digits-only IDs. Decimal, exponent, signed, whitespace, and hexadecimal aliases
are rejected instead of being allowed to delete a different textual representation of an ID.

## List forecast areas

`GET /api/forecast-areas` retrieves named label points from the two-hour feed, using the shared
provider cache. It is shared data and does not create or refresh a visitor session. Example shape:

```json
{
  "areas": [{ "name": "Ang Mo Kio", "latitude": 1.375, "longitude": 103.839 }]
}
```

The example is not an exhaustive area list. This route does not save locations. Provider failures
or no usable area metadata return **502**; unexpected failures return **500**.

## Record a frontend interaction

`POST /api/logs` accepts:

```json
{
  "event": "location_refresh_clicked",
  "metadata": { "locationId": 1 },
  "page": "/"
}
```

`event` must match `^[a-z][a-z0-9_.:-]{1,63}$`: 2–64 characters, starting with a lowercase letter.
Invalid or missing names return **422** with `{ "detail": "event is required" }`.

`metadata` is optional and recorded when it is a non-null object; `page` is optional and recorded
when it is a string. Unsupported optional types are ignored. Accepted events are written through
Pino and return **204**, without modifying locations or setting a session cookie.

## Error responses

Application errors use:

```json
{ "detail": "Location not found" }
```

| Status | Typical `detail`                                                      |
| ------ | --------------------------------------------------------------------- |
| 403    | `Cross-origin request rejected`                                       |
| 404    | `Location not found`                                                  |
| 409    | `Location already exists`                                             |
| 422    | `latitude and longitude are required`                                 |
| 422    | `Coordinates must be within Singapore (lat 1.1-1.5, lon 103.6-104.1)` |
| 502    | `Weather provider rate limit reached (HTTP 429)`                      |
| 502    | `Weather provider rejected request (check API key)`                   |
| 502    | `Unable to reach weather provider`                                    |
| 500    | `Internal server error`                                               |

Provider payload errors may supply other messages. The server has a generic 500 error handler,
not a separate malformed-JSON error mapper. It also has no dedicated JSON catch-all for unknown
API routes; frontend middleware or the production HTML fallback can handle unmatched paths.
Documentation has its own 404 response under `/docs/` instead of falling through to the dashboard.

## Try a request

With `curl`, use a cookie jar so requests share the same anonymous visitor session. Each separate
cookie jar is a separate visitor. The cookie file contains a session token; keep it private and do
not commit or share it.

```sh
base='http://weather-starter.localhost:1355'
curl -s -c cookies.txt -b cookies.txt "$base/api/locations"
curl -s -c cookies.txt -b cookies.txt -X POST "$base/api/locations" \
  -H "Content-Type: application/json" \
  -d '{"latitude": 1.35, "longitude": 103.85}'
curl -s -c cookies.txt -b cookies.txt -X POST "$base/api/locations/1/refresh"
```

In PowerShell, pass a shared web session so cookies persist across requests:

```powershell
$base = 'http://weather-starter.localhost:1355'
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
Invoke-RestMethod "$base/api/locations" -WebSession $session
$body = @{ latitude = 1.35; longitude = 103.85 } | ConvertTo-Json
$location = Invoke-RestMethod "$base/api/locations" -Method Post -ContentType 'application/json' -Body $body -WebSession $session
Invoke-RestMethod "$base/api/locations/$($location.id)/refresh" -Method Post -WebSession $session
```

The create request persists a real location for that session. Use a disposable `DATABASE_PATH` if
you are experimenting rather than managing your own saved locations.
