---
title: HTTP API
description: Weather Starter endpoints, JSON contracts, validation, and error semantics.
---

The application serves these routes on the same origin as its frontend. In development the base
URL is normally `http://weather-starter.localhost:1355`; direct production startup defaults to
`http://127.0.0.1:3000`.

Send JSON bodies with `Content-Type: application/json`. No authentication is implemented.
Use IDs returned by the API; the examples below use `1` only as an illustration.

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

It does not contact the weather provider or perform a fresh database query.

## List locations

`GET /api/locations` reads saved snapshots without refreshing them. Records are sorted by
`created_at` descending, then ID descending.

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

- **201:** insert the coordinate and attempt an initial weather refresh.
- **201 after `WeatherProviderError`:** keep and return the new placeholder location.
- **409:** an exact latitude/longitude pair is already saved.
- **422:** coordinates are missing, nonnumeric, or outside the supported bounds.
- **500:** an unexpected error; because insertion precedes the weather call, the location may
  already have been saved. List locations before retrying blindly.

The saved coordinates do not change to the matched forecast area's label point. Only the browser's
**Use my location** flow deliberately submits an area's coordinates.

## Read one location

`GET /api/locations/:id` returns the saved location and snapshot without contacting the provider.
A missing location returns **404** with `Location not found`.

## Refresh a location

`POST /api/locations/:id/refresh` requires no body. It reads the saved coordinate, obtains a
complete snapshot, writes it, and returns the updated location.

- **404:** no location exists for the ID.
- **502:** provider retrieval or forecast parsing failed; previous weather is preserved.
- **500:** unexpected internal failure.

The provider client can reuse national feed data for 60 seconds. Refresh does not guarantee a
new upstream observation or bypass the cache.

## Delete a location

`DELETE /api/locations/:id` returns **204** with an empty body when the record is removed. It
returns **404** with `Location not found` for missing records, repeated deletions, or malformed
IDs.

Deletion accepts digits-only IDs. Decimal, exponent, signed, whitespace, and hexadecimal aliases
are rejected instead of being allowed to delete a different textual representation of an ID.

## List forecast areas

`GET /api/forecast-areas` retrieves named label points from the two-hour feed, using the shared
provider cache. Example shape:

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
Pino and return **204**, without modifying locations.

## Error responses

Application errors use:

```json
{ "detail": "Location not found" }
```

| Status | Typical `detail`                                                      |
| ------ | --------------------------------------------------------------------- |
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

## Try a request

In PowerShell, using the default development URL:

```powershell
$base = 'http://weather-starter.localhost:1355'
Invoke-RestMethod "$base/api/locations"
$body = @{ latitude = 1.35; longitude = 103.85 } | ConvertTo-Json
$location = Invoke-RestMethod "$base/api/locations" -Method Post -ContentType 'application/json' -Body $body
Invoke-RestMethod "$base/api/locations/$($location.id)/refresh" -Method Post
```

The create request persists a real location. Use a disposable `DATABASE_PATH` if you are
experimenting rather than managing your own saved locations.
