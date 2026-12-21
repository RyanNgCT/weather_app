---
title: Development
description: Repository commands, checks, isolated tests, migrations, docs authoring, and troubleshooting.
---

Run commands from `weather_app`. See [Getting started](/docs/getting-started/) for Node/npm
requirements and environment setup. See [Deployment and operations](/docs/deployment/) for container
hosting, Turso, hosted migrations, and rollback.

## Command reference

| Command                     | Purpose                                                                                  |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| `npm run dev`               | Express + Vite through Portless                                                          |
| `npm run build`             | Frontend type-check/build, then backend compilation                                      |
| `npm start`                 | Serve compiled backend, frontend, and docs in production mode                            |
| `npm run lint`              | ESLint with zero warnings allowed                                                        |
| `npm run format`            | Write Prettier formatting across the repository                                          |
| `npm test`                  | Run backend Vitest tests                                                                 |
| `npm run test:watch`        | Watch backend tests                                                                      |
| `npm run doctor`            | Check the configured server's health and location list                                   |
| `npm run db:generate`       | Generate migrations from the Drizzle schema                                              |
| `npm run db:migrate`        | Apply migrations to the selected database (local SQLite by default, Turso if configured) |
| `npm run db:migrate:hosted` | Apply migrations to Turso only; never falls back to local SQLite                         |
| `npm run db:claim-legacy`   | Explicitly assign listed `visitor_id IS NULL` rows to an existing visitor                |
| `npm run docs`              | Start the Astro documentation server at `/docs`                                          |
| `npm run docs:build`        | Build static docs into `docs/dist`                                                       |
| `npm run docs:preview`      | Preview the built documentation                                                          |
| `npm run reset`             | **Destructive:** remove the configured local database files                              |

There is no root `typecheck` script. `npm run build` performs the application's TypeScript checks.
The docs build is separate from the application build; CI and the container build run both
`npm run build` and `npm run docs:build`.

## Validate changes

For application code:

```sh
npm run build
npm run lint
npm test
```

For documentation changes:

```sh
npm run docs:build
npx prettier --check "docs/src/content/docs/**/*.md" docs/astro.config.mjs
git diff --check
```

Check links and Mermaid output in the running documentation site at
`http://localhost:4321/docs/`. A Markdown-only change does not require the application test suite.
Prefer formatting only changed files while unrelated work is in progress; `npm run format` rewrites
the whole repository.

## Tests and isolation

`vitest.config.ts` selects `backend/src/**/*.test.ts`, uses the Node environment and fork pool,
disables file parallelism, and sets `NODE_ENV=test` with silent logs. Tests are rejected if hosted
Turso credentials are set in the environment.

| Test file                                | Coverage focus                                                             |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| `backend/src/server.test.ts`             | Health route and frontend-event validation                                 |
| `backend/src/routes/locations.test.ts`   | CRUD, bounds, per-visitor duplicates, refresh failures, visitor isolation  |
| `backend/src/weather.test.ts`            | Feed parsing, matching, nulls, caching, retries                            |
| `backend/src/dbConfig.test.ts`           | Local/Turso selection, partial credentials, required remote, test guard    |
| `backend/src/dbAdapter.test.ts`          | Local SQLite and Turso adapters                                            |
| `backend/src/migrations.test.ts`         | Ownership migrations on empty and pre-change databases                     |
| `backend/src/visitors.test.ts`           | Anonymous sessions, cookies, expiry, same-origin checks, ownership guards  |
| `backend/src/logger.test.ts`             | Secret redaction, log paths, stdout/file stream behavior                   |
| `backend/src/docsRouting.test.ts`        | `/docs` redirect, static assets, docs 404 isolation from frontend fallback |
| `backend/src/migrate.test.ts`            | Explicit migration CLI target selection and failure behavior               |
| `backend/src/schemaVerification.test.ts` | Schema verification and production initialization failure behavior         |
| `backend/src/claimLegacy.test.ts`        | Legacy claim parsing, dry-run, transactional conflict rollback, CLI output |
| `backend/src/shutdown.test.ts`           | Graceful shutdown draining, database close, timeout, signal registration   |
| `backend/src/startScript.test.ts`        | `npm start` signal forwarding to the compiled server                       |

Run a focused file:

```sh
npx vitest run backend/src/weather.test.ts
npx vitest run backend/src/routes/locations.test.ts
npx vitest run backend/src/visitors.test.ts
```

Route/server tests create a temporary database, set `DATABASE_PATH` **before dynamically importing**
the server/database module, and close the database before cleanup. `createApp` accepts
`serveFrontend: false`, `enableRequestLogging: false`, and an injected weather client, allowing
Supertest to exercise routes without Vite or real provider calls.

Provider tests stub `fetch`; use fixtures rather than relying on live network availability.
Do not point automated tests at the existing `backend/weather.db` or at a hosted database. Turso
adapter tests use injected fake clients rather than real credentials.

There is no configured frontend test suite, and Docker/Vercel preview checks require environment
access outside the automated suite. Manually check adding, geolocation, duplicate handling,
selection, deletion, refresh, empty states, and the expanded map. For shared UI changes, also check
mobile layout, keyboard navigation, focus handling, and all nine application themes. See the
protected-preview checklist in [Deployment and operations](/docs/deployment/#deployment-steps).

## Database migrations

1. Change `backend/src/schema.ts` and any affected provider/frontend contracts.
2. Update defaults and column/record mappings in `backend/src/db.ts`.
3. Run `npm run db:generate`.
4. Review and commit the generated SQL and metadata under `backend/drizzle`.

`npm run db:migrate` applies pending migrations through the selected adapter: local SQLite by
default, or Turso when both `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are configured.
`npm run db:migrate:hosted` (equivalent to `--hosted`) requires Turso and never silently falls back
to local SQLite. `@libsql/client` is an installed dependency used by the Turso adapter; migration
commands use the project's own runner (`backend/src/migrate.ts`), not the Drizzle Kit CLI.

Local development and tests auto-apply pending migrations when `backend/src/db.ts` initializes.
With `NODE_ENV=production`, startup **verifies** that all bundled migrations are applied and the
expected tables, columns, unique indexes, and absence of the obsolete global coordinate index
match; it does **not** apply migrations or modify data. Verification failures exit with a clear
message naming the migration command. Run hosted migrations explicitly before deploying:

```sh
# From a checkout or CI job with production/test-database environment variables
npm run db:migrate:hosted

# Compiled form available inside the container image or build output
node backend/dist/migrate.js --hosted
```

Migrations are bundled in the runtime image but never run during the Docker build.

To verify a migration locally, point `DATABASE_PATH` at a new disposable path and run
`npm run db:migrate`, or start the backend once (for example with `npm run dev`), then stop it:

```powershell
$env:DATABASE_PATH = 'backend/data/migration-check.db'
npm run db:migrate
Remove-Item Env:DATABASE_PATH
```

The backend creates the parent directory and applies migrations on startup in development. Choose a
new path for each independent migration experiment. `npm run db:generate` runs Drizzle Kit, which
loads `.env` from the working directory through its bundled `dotenv/config` before reading
`drizzle.config.ts`; values already set in the process environment take precedence. Migration and
claim commands (`db:migrate`, `db:migrate:hosted`, and `db:claim-legacy`) also load `.env` through
`dotenv/config`.

Legacy locations with `visitor_id = NULL` are preserved after migration but hidden from visitors.
To assign specific rows to an existing visitor, use the explicit, transactional claim command and
preview with `--dry-run` first:

```sh
npm run db:claim-legacy -- --visitor-id 3 --location-ids 1,2 --dry-run
npm run db:claim-legacy -- --hosted --visitor-id 3 --location-ids 1,2
```

See [Claim legacy rows](/docs/deployment/#claim-legacy-rows) for token-based targeting, conflict
rollback rules, and container usage.

**Do not use `npm run reset` as a routine migration step.** It removes the configured database
and its WAL/SHM files, losing saved locations, visitors, and snapshots. Stop the app and back up
data before any intentional reset. Never delete existing `backend/weather.db*` files to resolve a
build or docs problem.

## Documentation authoring

Pages live in `docs/src/content/docs/`. Each Markdown page needs frontmatter with a `title`;
`description` supplies page metadata. Its relative file path becomes the site route, and
`index.md` is the homepage.

Astro is configured with `base: '/docs'`, matching Express, which serves `docs/dist` at `/docs/`
and redirects `/docs` to `/docs/`. Author links with the `/docs/` prefix, for example
`[HTTP API](/docs/reference/api/)` or `[migrations](/docs/development/#database-migrations)`.
Relative page links would resolve against the wrong base. The docs header component provides a
**Back to app** link targeting `/`, which is the application root outside the docs base. Add the
final production `site` URL in `docs/astro.config.mjs` once it is chosen.

`docs/src/content.config.ts` uses Starlight's docs loader and schema. The sidebar is explicitly
configured in `docs/astro.config.mjs`; add new pages there in a suitable section.
The “Deployment” sidebar entry points at [Deployment and operations](/docs/deployment/).
The existing `docs/agents/` files are contributor guidance outside the published content collection.

Mermaid is registered **before** Starlight. Use a fenced block:

````md
```mermaid
flowchart LR
    Browser["Browser"] --> API["Express API"]
    API --> DB[("Turso or SQLite")]
```
````

`astro-mermaid` transforms the fence and renders its diagram in the browser, with automatic
light/dark theme support. The docs config bundles Astro's `cookie` dependency during prerendering
to avoid resolving Express's incompatible version. CI runs `npm run docs:build` on every matrix
platform.

## Troubleshooting

| Symptom                                        | What to check                                                                                  |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `npm.ps1` is blocked in PowerShell             | Use `npm.cmd` / `npx.cmd`; do not change execution policy just for npm                         |
| `node:sqlite` cannot be imported               | Use a supported Node.js version with built-in SQLite                                           |
| Production startup reports schema verification | Run `npm run db:migrate:hosted` for Turso or `npm run db:migrate` for local SQLite, then retry |
| Database configuration error                   | Check both Turso variables are set together, or neither; inspect `DATABASE_REQUIRE_REMOTE`     |
| New browser starts with an empty list          | Expected for a new or cleared anonymous session; each browser profile has its own list         |
| Old local locations are not visible            | Legacy `visitor_id IS NULL` rows are hidden; use the explicit claim command if intended        |
| `/docs/` links or assets fail                  | Run with the `/docs` base (`http://localhost:4321/docs/`) and prefix links with `/docs/`       |
| Doctor fails while the app is open             | Set `WEATHER_STARTER_URL` to the actual printed Portless URL                                   |
| First refresh is slow or returns 502           | Inspect provider errors, network access, and rate limits                                       |
| Snapshot seems unchanged                       | Feed cache lasts 60 seconds; upstream timestamps may not change                                |
| Location is saved as Not refreshed             | Initial provider refresh failed; try Refresh later                                             |
| Location detection fails                       | Check browser permissions, secure context, and supported bounds                                |
| Map background does not load                   | Check access to `tile.openstreetmap.org` and use map Retry                                     |
| Refresh finishes but still looks old           | Inspect `/api/locations` and backend logs; refresh errors have no dedicated UI banner          |

Logs default to `backend/logs/app.log` and stdout locally, and `/tmp/weather-app.log` (or
`LOG_FILE_PATH`) plus stdout in production. Sensitive request headers are redacted. A healthy
`/health` response alone does not prove that upstream weather requests work. See
[backend behavior](/docs/architecture/backend/) for timeouts and error handling.
