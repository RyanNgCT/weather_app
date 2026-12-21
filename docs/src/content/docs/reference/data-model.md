---
title: Data model
description: Database selection, tables, visitor sessions, location and snapshot contracts, units, and persistence rules.
---

## Persistence layout

`backend/src/dbConfig.ts` validates database environment variables and selects one adapter from
`backend/src/dbAdapter.ts`. Both adapters expose the query, batch, and close operations required by
Drizzle and the migration runner through `drizzle-orm/sqlite-proxy`:

| Selected adapter | Implementation                                                           |
| ---------------- | ------------------------------------------------------------------------ |
| Local SQLite     | Node's built-in `DatabaseSync` (`node:sqlite`), with WAL enabled         |
| Turso            | `@libsql/client/web` against `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` |

Selection rules:

- Neither Turso variable set: use local SQLite at `DATABASE_PATH` or `backend/weather.db`,
  resolved from the working directory.
- Both `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` set: use Turso. The URL must be a valid
  `libsql://` or `https://` URL.
- Only one Turso variable set: fail with a configuration error.
- `DATABASE_REQUIRE_REMOTE=true` without Turso: fail; there is no local fallback.
- `NODE_ENV=test` with either hosted credential set: fail; tests must use local SQLite.
- Error messages never include database URLs, tokens, or migration hashes.

For local SQLite, the parent directory is created on initialization. Pending migrations from
`backend/drizzle` are applied automatically on startup in development and tests. When
`NODE_ENV=production`, startup instead runs read-only schema verification against the bundled
migrations and fails clearly if anything is missing, pending, or drifted; it does not apply
migrations or modify data. See [Database migrations](/docs/development/#database-migrations).

There are two application tables, `visitors` and `locations`. `locations` stores coordinates and
the latest weather snapshot in the same row. Drizzle also maintains migration bookkeeping
(`__drizzle_migrations`). There is no separate user-account, forecast, or observation-history table.

```mermaid
flowchart LR
    Visitor["visitors: one anonymous browser session"] -->|"owns via visitor_id"| Row["locations rows"]
    API["Location JSON: id, coordinates, created_at, weather"] <-->|"rowToRecord / weatherToColumns"| Row
    Row --> Scalars["Coordinate and weather scalar columns"]
    Row --> Arrays["forecast_periods and daily_forecast: JSON text"]
    Refresh["Successful refresh"] -->|"UPDATE the same row"| Row
```

Drizzle definitions use camelCase property names; SQL columns and serialized API fields use
snake_case. The API nests weather fields under `weather`, although SQL stores them as columns of
the location row.

## Visitors and anonymous sessions

The `visitors` table stores anonymous browser sessions. Raw session tokens never reach the
database; only their SHA-256 hashes are stored.

| Column         | SQL type / constraint               | Meaning                                      |
| -------------- | ----------------------------------- | -------------------------------------------- |
| `id`           | `integer PRIMARY KEY AUTOINCREMENT` | Internal visitor ID used for ownership       |
| `token_hash`   | `text NOT NULL`, unique index       | SHA-256 hex hash of the session cookie token |
| `created_at`   | `text NOT NULL`                     | ISO timestamp when the session was created   |
| `last_used_at` | `text NOT NULL`                     | ISO timestamp of the last valid session use  |

- **Index:** unique index `visitors_token_hash_unique` on `token_hash`.
- **Tokens:** 32 cryptographically random bytes, base64url-encoded in an `HttpOnly` cookie. The
  production cookie is `__Host-weather-visitor` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no
  `Domain`); local HTTP development uses the non-`Secure` `weather-visitor` cookie.
- **Sliding expiry:** a session is valid for 90 days after `last_used_at`. Each valid request updates
  `last_used_at` and refreshes the cookie's `Max-Age`. Expired or malformed cookies are treated as
  absent and start a new visitor.
- **Cleanup:** expired visitors and the locations they own are deleted in one transactional batch at
  most once per process hour. Legacy rows with `visitor_id IS NULL` are never touched.
- **Persistence:** session rows live in the selected database, so a browser's list survives
  container cold starts and redeployments while its session is valid.

Clearing cookies loses access to that browser's list; a new anonymous list begins. There are no
accounts, cross-device sync, or recovery.

## Location fields

| Column       | SQL type / constraint                       | Meaning                                                       |
| ------------ | ------------------------------------------- | ------------------------------------------------------------- |
| `id`         | `integer PRIMARY KEY AUTOINCREMENT`         | Auto-incrementing integer primary key                         |
| `visitor_id` | `integer REFERENCES visitors(id)`, nullable | Owning visitor; `NULL` only for preserved legacy rows         |
| `latitude`   | `REAL NOT NULL`                             | Saved latitude                                                |
| `longitude`  | `REAL NOT NULL`                             | Saved longitude                                               |
| `created_at` | `text NOT NULL`                             | Creation timestamp stored as text                             |
| weather cols | nullable scalars; non-null JSON text arrays | Latest saved snapshot, assembled into the API `weather` field |

`visitor_id` is an internal ownership column and is not included in serialized location responses.

The origin ownership migration (`backend/drizzle/0001_broad_steel_serpent.sql`) created
`visitors`, added nullable `locations.visitor_id`, dropped the old global unique index
`locations_latitude_longitude_unique`, and created the composite unique index
`locations_visitor_id_latitude_longitude_unique` on `(visitor_id, latitude, longitude)`.
Duplicate detection is therefore scoped per visitor: two visitors can independently save identical
coordinates, while a duplicate within one visitor's list returns **409**. Duplicate detection uses
exact coordinates, not the forecast-area name. Sorting is newest `created_at` first, with descending
ID as a tie-breaker.

### Legacy unowned rows

Rows created before visitor ownership have `visitor_id = NULL`. They are preserved by the migration,
but every visitor query filters by `visitor_id`, so these rows are hidden from all visitors. They are
never assigned automatically to a new or existing visitor. The explicit, transactional
`npm run db:claim-legacy` procedure can assign only listed legacy rows to an existing visitor; see
[Claim legacy rows](/docs/deployment/#claim-legacy-rows). Starting production with an empty database
is the simplest option, and local legacy rows are not auto-imported.

Creation uses `new Date().toISOString().slice(0, 19)`. The timestamp is generated from UTC but has
no milliseconds or timezone suffix in its serialized form; clients should not assume it is a
fully timezone-qualified ISO timestamp. Visitor timestamps use full ISO strings.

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

- `visitor_id` set on the server from the validated session, never from request input.
- `condition: "Not refreshed"` and `source: "not-refreshed"`.
- `null` for other scalar weather values.
- Empty forecast arrays.

Every read, update, and delete includes both `id` and `visitor_id` in its database condition. A
successful refresh replaces **all** weather fields in that row, including valid missing values
and empty arrays. A provider failure prevents the update. Numeric zero is a measurement, not a
missing-data marker.

Refreshes do not change coordinates, ownership, or `created_at`, and they do not append history.
Deletion removes the entire row. A process restart or redeployment retains visitors and locations
in the database but clears the weather client's in-memory feed cache.

## Schema changes and local data

The contract is represented in `backend/src/schema.ts`, provider types in `backend/src/weather.ts`,
and frontend types in `frontend/src/types.ts`. A stored field change also needs defaults and
record mappings in `backend/src/db.ts`, plus an intentional migration. Production startup
verification expects the bundled migrations to match and the `locations`/`visitors` tables, unique
indexes, and absence of the obsolete global coordinate index to be present.

Follow the [migration workflow](/docs/development/#database-migrations) and validate with an
isolated database. `backend/weather.db`, `backend/weather.db-wal`, and `backend/weather.db-shm`
contain local data. Do not delete or reset them to resolve a documentation, migration, or build
problem.
