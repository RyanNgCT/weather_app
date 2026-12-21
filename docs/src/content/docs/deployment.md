---
title: Deployment and operations
description: Host Weather Starter in one container with Turso, anonymous sessions, migrations, and rollback.
---

Weather Starter deploys as **one Vercel Container** backed by **one shared Turso database**.
The container serves every part of the product from the same origin:

| Path      | Served content                                    |
| --------- | ------------------------------------------------- |
| `/`       | Built React dashboard (`frontend/dist`)           |
| `/docs/`  | Built Astro/Starlight documentation (`docs/dist`) |
| `/api/*`  | Express API                                       |
| `/health` | Health check                                      |

Saved locations are isolated by an anonymous per-browser visitor session. There are no user
accounts, sign-in, cross-device synchronization, or account recovery. Clearing the session cookie
starts a new anonymous list; sessions expire after 90 days of inactivity.

:::caution[Owner authorization required]
Provisioning Vercel projects and Turso databases, configuring secrets, migrating a hosted database,
and opening production access require the repository owner's authorization and cloud-account access.
This page describes the procedure; it does not provision or deploy anything.
:::

## Anonymous sessions and ownership

- **Cookie, not an account.** Location APIs issue an opaque random session token in an `HttpOnly`
  cookie. Only the SHA-256 hash of the token is stored in the `visitors` table.
- **Cookie names and attributes.** Production (`NODE_ENV=production`) uses
  `__Host-weather-visitor` with `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, and no `Domain`
  attribute. Local HTTP development uses the separate non-`Secure` `weather-visitor` cookie.
- **Sliding 90-day expiry.** Each valid request refreshes `visitors.last_used_at` and the cookie's
  `Max-Age`. Expired or malformed tokens are treated as absent and start a new visitor. Expired
  visitors and their locations are pruned at most once per process hour.
- **Persisted in the database.** Session records live in Turso (or local SQLite in development), not
  container memory, so a browser keeps the same list across cold starts and redeployments while its
  session is valid.
- **Sessions only on location APIs.** `GET /health`, `POST /api/logs`, `GET /api/forecast-areas`,
  and `/docs/` do not read or set the session cookie.
- **Ownership on every operation.** Listing, reading, refreshing, updating, and deleting locations
  include the resolved visitor ID in their database conditions. Another visitor's location behaves
  like a missing location and returns **404**. Duplicate coordinates return **409** only within
  one visitor's list; two visitors can independently save the same coordinates.
- **Request hardening.** Visitor-specific location responses send
  `Cache-Control: private, no-store`, and state-changing location requests from another browser
  origin are rejected with **403**. No permissive CORS is enabled.
- **Legacy rows stay hidden.** Rows whose `locations.visitor_id IS NULL` are preserved by the
  migration but never returned to visitors. They are never assigned automatically. See
  [Claim legacy rows](#claim-legacy-rows).

See the [HTTP API reference](/docs/reference/api/) and [data model](/docs/reference/data-model/) for
the full contract.

## Environment variables

Configure these in the Vercel project settings (or a local `.env` for development). `.env.example`
lists local options (`WEATHER_API_KEY`, Portless settings, and optional `DATABASE_PATH`); add the
hosting variables from the table below to `.env` or the hosting environment when needed. **Never
commit `.env`**, and never give preview deployments production database credentials.

| Variable                  | Production value           | Purpose                                                          |
| ------------------------- | -------------------------- | ---------------------------------------------------------------- |
| `NODE_ENV`                | `production`               | Production server behavior, cookie attributes, schema verify     |
| `PORT`                    | `3000`                     | Container listening port; Express binds `0.0.0.0`                |
| `TURSO_DATABASE_URL`      | Your Turso `libsql://` URL | Hosted database URL (`libsql://` or `https://` only)             |
| `TURSO_AUTH_TOKEN`        | Your Turso database token  | Hosted database credential                                       |
| `DATABASE_REQUIRE_REMOTE` | `true`                     | Fail instead of falling back to an ephemeral local SQLite file   |
| `LOG_FILE_PATH`           | `/tmp/weather-app.log`     | Writable file log location inside the container                  |
| `WEATHER_API_KEY`         | Optional                   | Sends `x-api-key` to the weather provider for higher rate limits |

Local development also uses `DATABASE_PATH` (default `backend/weather.db`), `PORTLESS_PORT`,
`PORTLESS_HTTPS`, `WEATHER_STARTER_URL`, and `LOG_LEVEL`. The legacy claim command can read
`WEATHER_VISITOR_TOKEN` from the environment.

### Configuration rules

Database selection is validated by `backend/src/dbConfig.ts`:

- **Neither Turso variable set:** use local SQLite at `DATABASE_PATH` or `backend/weather.db`.
- **Both `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` set:** use the hosted Turso adapter.
- **Only one Turso variable set:** fail with a configuration error.
- **`DATABASE_REQUIRE_REMOTE=true` without Turso:** fail; no local fallback.
- **`NODE_ENV=test` with either hosted credential set:** fail; tests must stay on local SQLite.
- **Invalid Turso URL:** fail unless it is a valid `libsql://` or `https://` URL with a hostname.

Error messages never print database URLs, tokens, or migration hashes.

## Migrations

Run migration commands from the repository root. They load `.env` through `dotenv/config` and
close the selected adapter when finished.

| Command                     | Target and behavior                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `npm run db:generate`       | Generate Drizzle SQL and metadata into `backend/drizzle` from the schema               |
| `npm run db:migrate`        | Apply migrations to the selected adapter: local SQLite by default, Turso if configured |
| `npm run db:migrate:hosted` | Require Turso configuration (`--hosted`); never silently falls back to local SQLite    |

:::caution[Production startup does not migrate]
When `NODE_ENV=production`, `backend/src/db.ts` **verifies** the expected schema and exits with a
clear error on failure. It does not apply migrations, so multiple container instances cannot race
to migrate the same database. Only local development and tests auto-apply pending migrations at
startup.
:::

Verification checks the bundled `backend/drizzle` journal against `__drizzle_migrations`, requires
the expected tables and owning indexes, and rejects missing, pending, drifted, or unexpected
migration history. A failure message points to the migration command needed.

### Release order

1. Generate and review migrations with `npm run db:generate`; commit the SQL and metadata.
2. Back up/dump the production Turso database before applying migrations.
3. Run the hosted migration **once** before deploying schema-dependent code or a container:
   - from a checkout or CI job with production environment variables:
     `npm run db:migrate:hosted`
   - or using the compiled output inside the image/build context:
     `node backend/dist/migrate.js --hosted`
4. Deploy the container. Startup verifies the schema and fails clearly if the database is missing,
   outdated, or drifted.
5. Keep the previous deployment available until the new one passes validation.

Migrations are bundled in the runtime image (`/app/backend/drizzle`) but **never run during the
Docker image build**. Locally, verify migration work against a disposable `DATABASE_PATH`; do not
point experiments at your existing local database.

## Claim legacy rows

The ownership migration keeps pre-existing rows with `visitor_id = NULL` for compatibility. Those
rows are hidden from all ordinary visitor queries and are never assigned automatically. Local legacy
rows are not imported into production automatically; **starting with an empty production database
is the simplest option**.

To deliberately assign specific legacy rows to an existing visitor:

```sh
# Preview the claim without changing anything
npm run db:claim-legacy -- --visitor-id 3 --location-ids 1,2 --dry-run

# Apply the claim against the selected database (Turso if configured; local SQLite otherwise)
npm run db:claim-legacy -- --visitor-id 3 --location-ids 1,2

# Require Turso (never fall back to local SQLite), e.g. for production
npm run db:claim-legacy -- --hosted --visitor-id 3 --location-ids 1,2

# Inside the built container image
node backend/dist/claimLegacy.js --hosted --visitor-id 3 --location-ids 1,2
```

Instead of a numeric visitor ID, you can identify the target visitor by presenting its existing
session token through the `WEATHER_VISITOR_TOKEN` environment variable. Prefer setting it from a
secret store or interactive prompt rather than typing the token inline, so it does not end up in
shell history or process listings. Do not combine it with `--visitor-id`.

```sh
npm run db:claim-legacy -- --location-ids 1,2
```

Rules enforced by `backend/src/claimLegacy.ts`:

- Only explicitly listed `--location-ids` (or single `--location-id`) are considered. There is no
  "claim all" mode.
- Only rows with `visitor_id IS NULL` are claimed. Already-owned rows are skipped and missing IDs
  are reported.
- The target visitor must already exist. The command verifies the schema first.
- The update runs as one transactional batch. If claiming would violate the target visitor's
  `(visitor_id, latitude, longitude)` uniqueness, the whole claim rolls back.
- Tokens and hashes are never printed.

## Deployment steps

These steps require owner authorization.

1. **Create the Vercel project.** Connect it to `RyanNgCT/weather_app`, use the repository root as
   the Vercel **Root Directory**, and select the **Container** framework preset. `vercel.json`
   declares `"framework": "container"` and `"regions": ["sin1"]`.
2. **Create Turso databases.** Create one production Turso database. If working previews are
   enabled, create a **separate** preview Turso database.
3. **Configure environment variables.**
   - Production environment: `NODE_ENV=production`, `PORT=3000`, production
     `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, `DATABASE_REQUIRE_REMOTE=true`,
     `LOG_FILE_PATH=/tmp/weather-app.log`, and optional `WEATHER_API_KEY`.
   - Preview environment: the preview database's `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, plus
     `DATABASE_REQUIRE_REMOTE=true` so a missing preview configuration fails instead of silently
     using ephemeral local storage. Never use production database credentials in previews.
     `NODE_ENV=production` and `PORT=3000` are provided by the image's `ENV`; set them explicitly too
     if your hosting environment does not use the image defaults.
4. **Run the hosted migration.** Apply `npm run db:migrate:hosted` (or
   `node backend/dist/migrate.js --hosted`) against the target database with that environment's
   credentials before deploying the matching code.
5. **Keep the first deployment protected.** Use Vercel deployment protection until visitor
   isolation and hosted persistence checks pass. Do not open production access until the owner
   approves the validation results.
6. **Validate a protected preview** against its non-production database before promoting:
   - Two browser profiles receive separate visitors and see different saved-location lists.
   - Visitor B cannot read, refresh, or delete Visitor A's locations; those IDs behave as missing
     and return **404**.
   - Both visitors can independently save **Bishan**; a duplicate within one visitor still
     returns **409**.
   - Saved lists survive a redeployment and a cold start.
   - Clearing cookies starts a new anonymous list.
   - `/docs/` and `/docs` (redirect), nested pages, search, styles, scripts, and images work
     beneath `/docs/`. Unknown docs URLs show the docs 404 page, not the dashboard.
   - The **Docs** link beside the theme selector works with keyboard and mobile layouts.
   - Geolocation, deletion, weather refresh, snapshot preservation, and all available themes still
     behave correctly.
   - Container startup verifies the schema, and request logs do not contain cookies or other
     credentials.
7. **Promote production** only after preview validation passes and the owner approves. Run the
   production hosted migration once before the production deployment when the schema changed.

### Deployment automation

Vercel's built-in Git deployment does not wait for independent CI checks, so a failing commit can
still be deployed automatically. For initial protected-preview iteration that is acceptable. Before
enabling automatic production releases with hosted migrations, choose one workflow that runs
validation **and** the production migration command before deployment. If GitHub Actions owns
production deployment, disable competing automatic Vercel Git production deployments.

The Astro `site` option in `docs/astro.config.mjs` remains unset; add the final production URL there
once it has been chosen.

## Rollback

- **Application code:** use Vercel's instant rollback to the previous deployment. Keep the previous
  deployment available until the new one is validated.
- **Migrations are forward-only/additive.** Back up/dump Turso before applying any migration. If
  the earlier app code remains compatible with the migrated schema, roll back the app code only.
- **Incompatible schema changes:** restore the backup into a new Turso database, then repoint
  `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for the deployment and redeploy/restart so the new
  configuration takes effect. Never point rollback at a database you have not verified.
- **Local data:** do not delete or reset existing `backend/weather.db`, `backend/weather.db-wal`, or
  `backend/weather.db-shm` files as part of deployment or rollback troubleshooting. `npm run reset`
  is destructive and only for an explicit, authorized reset.

## Logging and shutdown

- Logs go to stdout and optionally a file: `LOG_FILE_PATH` when set, otherwise
  `/tmp/weather-app.log` in production and `backend/logs/app.log` locally. File logging is
  best-effort; stdout remains the primary container log stream.
- Pino redacts `cookie`, `authorization`, `x-api-key`, and `set-cookie` headers. Never log session
  tokens or their hashes.
- On `SIGTERM` or `SIGINT`, the server stops accepting connections, drains in-flight requests,
  closes idle keep-alive sockets, and closes the database adapter. A hung connection forces exit
  after 10 seconds.

## Limitations

- **Shared deployment, isolated data.** All visitors share one container and one database; only
  location rows are isolated by visitor.
- **No accounts or recovery.** There is no sign-in, cross-device sync, list sharing, or way to
  recover a list after losing the session cookie. Treat saved lists as disposable per-browser data.
- **Cold starts are possible.** Containers scale down when idle, so the first request after idle
  may be slower. Session records and locations survive because they are stored in the database.
- **Per-instance weather caching.** The 60-second feed cache, in-flight deduplication, and provider
  rate-limit retry coordination live in process memory per container instance.
- **Abuse controls are separate.** Per-visitor ownership is not a rate limiter. Add appropriate
  abuse and rate controls before promoting the app widely.
- **Platform limits.** Public production remains subject to Vercel Container Runtime availability,
  plan usage allowances, and the database provider's limits.
