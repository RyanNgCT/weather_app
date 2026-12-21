---
title: Data model
description: SQLite layout, location and snapshot contracts, units, and persistence rules.
---

## Persistence layout

`backend/src/db.ts` opens SQLite using Node's `DatabaseSync`, enables write-ahead logging (WAL),
and exposes Drizzle persistence helpers through `drizzle-orm/sqlite-proxy`.

The default database is `backend/weather.db`, resolved from the working directory.
`DATABASE_PATH` overrides it. The parent directory is created on initialization, and migrations
from `backend/drizzle` are applied before the persistence helpers are used.

There is one application table, `locations`. It stores coordinates and the latest snapshot in
the same row. Drizzle also maintains migration bookkeeping. There is no separate user, forecast,
or observation-history table.

```mermaid
flowchart LR
    API["Location JSON: id, coordinates, created_at, weather"] <-->|"rowToRecord / weatherToColumns"| Row["One locations row"]
    Row --> Scalars["Coordinate and weather scalar columns"]
    Row --> Arrays["forecast_periods and daily_forecast: JSON text"]
    Refresh["Successful refresh"] -->|"UPDATE the same row"| Row
```

Drizzle definitions use camelCase property names; SQL columns and serialized API fields use
snake_case. The API nests weather fields under `weather`, although SQL stores them as columns of
the location row.

## Location fields

| Field        | Type   | Meaning                                               |
| ------------ | ------ | ----------------------------------------------------- |
| `id`         | number | Auto-incrementing SQLite integer primary key          |
| `latitude`   | number | Saved latitude, SQL `REAL NOT NULL`                   |
| `longitude`  | number | Saved longitude, SQL `REAL NOT NULL`                  |
| `created_at` | string | Creation timestamp stored as text                     |
| `weather`    | object | Latest saved snapshot, assembled from weather columns |

The latitude/longitude pair has a unique index. Duplicate detection is based on exact coordinates,
not the forecast-area name. Sorting is newest `created_at` first, with descending ID as a
tie-breaker.

Creation uses `new Date().toISOString().slice(0, 19)`. The timestamp is generated from UTC but has
no milliseconds or timezone suffix in its serialized form; clients should not assume it is a
fully timezone-qualified ISO timestamp.

## Snapshot fields

All scalar weather fields are nullable in the stored/frontend contract. The provider client returns
strings for the core forecast fields on a successful refresh. Arrays are always present, using
`[]` when no entries are available.

| Field                    | Type           | Meaning / unit                                       |
| ------------------------ | -------------- | ---------------------------------------------------- |
| `condition`              | string or null | Two-hour area forecast text                          |
| `observed_at`            | string or null | Two-hour update timestamp, falling back to timestamp |
| `source`                 | string or null | `api-open.data.gov.sg` after a successful refresh    |
| `area`                   | string or null | Matched or fallback two-hour forecast-area name      |
| `valid_period_text`      | string or null | Two-hour forecast validity label                     |
| `temperature_c`          | number or null | Nearby reporting station, °C                         |
| `humidity_percent`       | number or null | Nearby reporting station, %                          |
| `rainfall_mm`            | number or null | Nearby station rainfall reading, mm                  |
| `wind_speed_knots`       | number or null | Nearby station wind speed, knots                     |
| `wind_direction_degrees` | number or null | Nearby station wind direction, degrees               |
| `forecast_low_c`         | number or null | General low from the 24-hour forecast, °C            |
| `forecast_high_c`        | number or null | General high from the 24-hour forecast, °C           |
| `uv_index`               | number or null | Nationwide UV index                                  |
| `psi_twenty_four_hourly` | number or null | Nearest region's 24-hour PSI                         |
| `pm25_one_hourly`        | number or null | Same region's one-hour PM2.5, µg/m³                  |
| `air_quality_region`     | string or null | Region used for PSI and PM2.5                        |
| `forecast_periods`       | array          | Regional periods from the 24-hour feed               |
| `daily_forecast`         | array          | National daily outlooks from the four-day feed       |

The single `source` label describes the primary forecast provider, not the host of every feed.
The four-day outlook comes from the legacy `api.data.gov.sg` host. `observed_at` is not a
per-metric timestamp and does not represent the local time of pressing Refresh.

### Forecast array shapes

```ts
interface ForecastPeriod {
  label: string;
  forecast: string;
}

interface DailyForecast {
  date: string;
  forecast: string;
  temperature_low_c: number | null;
  temperature_high_c: number | null;
}
```

Both arrays are stored as non-null JSON-mode text columns, not separate rows. Periods without a
label or forecast text, and daily entries without a date or forecast text, are filtered out by
the provider client.

## Defaults and updates

New locations begin with:

- `condition: "Not refreshed"` and `source: "not-refreshed"`.
- `null` for other scalar weather values.
- Empty forecast arrays.

A successful refresh replaces **all** weather fields in that row, including valid missing values
and empty arrays. A provider failure prevents the update. Numeric zero is a measurement, not a
missing-data marker.

Refreshes do not change coordinates or `created_at`, and they do not append history. Deletion
removes the entire row. A process restart retains rows but clears the weather client's in-memory
feed cache.

## Schema changes and local data

The contract is represented in `backend/src/schema.ts`, provider types in `backend/src/weather.ts`,
and frontend types in `frontend/src/types.ts`. A stored field change also needs defaults and
record mappings in `backend/src/db.ts`, plus an intentional migration.

Follow the [migration workflow](/docs/development/#database-migrations) and validate with an isolated
database. `backend/weather.db`, `backend/weather.db-wal`, and `backend/weather.db-shm` contain
local data. Do not delete them to resolve a documentation or build problem.
