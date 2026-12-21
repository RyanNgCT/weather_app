---
title: Deployment and operations
description: Deploy Weather Starter with Vercel Containers and Turso.
---

Weather Starter deploys as **one Vercel Container** backed by **one shared Turso database**,
serving `/` (React dashboard), `/docs/` (Astro docs), `/api/*`, and `/health` from one origin.
Saved locations use anonymous per-browser sessions: no accounts, cross-device sync, or recovery;
clearing the cookie starts a new list. See the [HTTP API](/docs/reference/api/) and
[data model](/docs/reference/data-model/) for contracts.

## Anonymous sessions and ownership

- **Cookies:** production uses `__Host-weather-visitor` (`HttpOnly`, `Secure`, `SameSite=Lax`,
  `Path=/`, no `Domain`); local HTTP dev uses non-`Secure` `weather-visitor`. Sessions expire after
  90 days of inactivity (sliding: valid requests refresh `last_used_at` and `Max-Age`);
  invalid/expired cookies start a new visitor.
- **Storage and scope:** only SHA-256 token hashes are stored in `visitors`; DB-backed sessions
  survive cold starts and redeploys. Cookies apply only to `/api/locations/*`; `/health`,
  `/api/logs`, `/api/forecast-areas`, and `/docs/` do not.
- **Ownership and guards:** all location operations filter by visitor ID; another visitor's ID
  returns **404**, and duplicates return **409** per visitor while different visitors can save the
  same place. Responses send `Cache-Control: private, no-store`; cross-origin mutations return
  **403**; no permissive CORS.
- **Legacy rows:** `locations.visitor_id IS NULL` rows are preserved, hidden, and never
  auto-assigned; see [Claim legacy rows](#claim-legacy-rows).

## Environment variables

Set production values in Vercel. `.env.example` lists local options (`WEATHER_API_KEY`, Portless
settings, optional `DATABASE_PATH`); add hosting variables to `.env` or the hosting environment when
needed. **Never commit `.env`** or use production credentials in previews.

| Variable                  | Production value           | Purpose                                                          |
| ------------------------- | -------------------------- | ---------------------------------------------------------------- |
| `NODE_ENV`                | `production`               | Production server behavior, cookie attributes, schema verify     |
| `PORT`                    | `3000`                     | Container listening port; Express binds `0.0.0.0`                |
| `TURSO_DATABASE_URL`      | Your Turso `libsql://` URL | Hosted database URL (`libsql://` or `https://` only)             |
| `TURSO_AUTH_TOKEN`        | Your Turso database token  | Hosted database credential                                       |
| `DATABASE_REQUIRE_REMOTE` | `true`                     | Fail instead of falling back to an ephemeral local SQLite file   |
| `LOG_FILE_PATH`           | `/tmp/weather-app.log`     | Writable file log location inside the container                  |
| `WEATHER_API_KEY`         | Optional                   | Sends `x-api-key` to the weather provider for higher rate limits |

### Configuration rules

- Neither Turso variable: local SQLite (`DATABASE_PATH` or `backend/weather.db`); both set (valid
  `libsql://`/`https://` URL): Turso; only one or invalid URL: fail.
- `DATABASE_REQUIRE_REMOTE=true` without Turso: fail (no fallback). `NODE_ENV=test` with either
  hosted credential: fail. Errors never print URLs, tokens, or hashes.

## Migrations

Commands run from the repo root and load `.env` via `dotenv/config`.

| Command                     | Behavior                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `npm run db:generate`       | Generate Drizzle SQL and metadata in `backend/drizzle` from the schema                 |
| `npm run db:migrate`        | Apply migrations to the selected adapter: local SQLite by default, Turso if configured |
| `npm run db:migrate:hosted` | Require Turso (`--hosted`); never silently falls back to local SQLite                  |

**Production verifies, does not migrate.** With `NODE_ENV=production`, startup checks bundled
migrations and expected schema (tables, columns, unique indexes, no obsolete global index), failing
clearly if missing, pending, or drifted; it never applies migrations. Dev/test startup auto-applies
migrations.

### Release order

1. Run `npm run db:generate`; review and commit SQL/metadata in `backend/drizzle`.
2. Back up/dump production Turso before migrating.
3. Apply migrations once before deploying schema-dependent code: `npm run db:migrate:hosted`
   (checkout/CI with env) or `node backend/dist/migrate.js --hosted` (compiled output/image).
4. Deploy and confirm schema verification; keep the previous deployment until validated.

Migrations are bundled in the image (`/app/backend/drizzle`) but **never run during Docker builds**.
Test locally with a disposable `DATABASE_PATH`, never your existing database.

## Claim legacy rows

Legacy rows are not auto-imported; **starting production empty is simplest**. Claim explicit rows
for an existing visitor:

```sh
npm run db:claim-legacy -- --visitor-id 3 --location-ids 1,2 --dry-run
npm run db:claim-legacy -- --hosted --visitor-id 3 --location-ids 1,2
node backend/dist/claimLegacy.js --hosted --visitor-id 3 --location-ids 1,2
```

- Omit `--hosted` to use the selected database (Turso if configured, else local SQLite); `--hosted`
  requires Turso and never falls back.
- Target the visitor with `--visitor-id <id>` or `WEATHER_VISITOR_TOKEN` from a secret store/prompt
  (never inline in shell history), not both: `npm run db:claim-legacy -- --location-ids 1,2`.
- Only listed `--location-ids`/`--location-id` `visitor_id IS NULL` rows are claimed (no claim-all).
  The visitor must exist; owned rows are skipped, missing IDs reported; one transactional batch
  rolls back on conflicts; tokens/hashes are never printed.

## Deployment steps

1. **Vercel (owner authorization required):** connect `RyanNgCT/weather_app`, repo root as Root
   Directory, Container framework preset (`vercel.json`: `framework: container`, region `sin1`).
2. **Turso:** create production plus, if previews are enabled, a **separate** preview database.
3. **Environment:** Production: `NODE_ENV=production`, `PORT=3000` (or image `ENV`), production
   `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN`, `DATABASE_REQUIRE_REMOTE=true`,
   `LOG_FILE_PATH=/tmp/weather-app.log`, optional `WEATHER_API_KEY`. Preview: preview
   `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` + `DATABASE_REQUIRE_REMOTE=true`, never production
   credentials; `NODE_ENV`/`PORT` come from image `ENV` unless overridden.
4. **Migrate before deploy:** `npm run db:migrate:hosted` (or `node backend/dist/migrate.js
--hosted`) against the target database with its credentials.
5. **Protect the first deployment** with Vercel deployment protection. Validate a protected preview
   against its non-production database:
   - two profiles see separate lists; Visitor B gets **404** for Visitor A's IDs
     (read/refresh/delete); both save Bishan independently, **409** within a visitor; lists persist
     across redeploy/cold start; clearing cookies starts a new list;
   - `/docs` redirects to `/docs/`; nested pages, search, assets work; unknown docs URLs show docs
     404, not dashboard; Docs link works with keyboard/mobile;
   - geolocation, delete, refresh, snapshot preservation, themes, log redaction, and startup schema
     verification pass.
6. **Promote** only after preview passes and owner approval; run the production hosted migration
   once beforehand when schema changes.

Vercel Git auto-deploy does not wait for CI; before automatic production releases with migrations,
use one workflow that runs validation **and** the production migration first. If GitHub Actions owns
production deploy, disable competing automatic Vercel Git production deployments. Astro `site` in
`docs/astro.config.mjs` stays unset until a production URL is chosen.

## Rollback

- **App:** Vercel instant rollback to the previous deployment; keep the old one until validated.
- **Schema:** migrations are forward-only/additive; back up/dump Turso first. Roll back app only if
  old code is schema-compatible; otherwise restore the backup into a new Turso database, repoint
  `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN`, and redeploy/restart.
- **Local data:** never delete/reset `backend/weather.db*`; `npm run reset` is destructive and only
  for authorized resets.

## Logging and shutdown

- Logs go to stdout plus optional `LOG_FILE_PATH`, else `/tmp/weather-app.log` (production) or
  `backend/logs/app.log` (local); file logging is best-effort.
- Pino redacts `cookie`, `authorization`, `x-api-key`, and `set-cookie`; never log tokens or hashes.
- On `SIGTERM`/`SIGINT`, drain in-flight requests, close idle connections and the DB adapter, and
  force-exit after 10 seconds if hung.

## Limitations

- **Shared deployment:** one container/database, with only location rows isolated per visitor.
- **No recovery:** no accounts, cross-device sync, sharing, or recovery after losing the cookie.
- **Cold starts:** idle containers scale down; DB-backed sessions/locations persist, but requests may
  be slower.
- **Caching and limits:** per-instance 60-second feed cache and rate-limit coordination; add abuse
  controls before wide promotion (ownership is not a rate limiter). Subject to Vercel Container
  Runtime availability, plan allowances, and database provider limits.
