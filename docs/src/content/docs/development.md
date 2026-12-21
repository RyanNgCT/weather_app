---
title: Development
description: Repository commands, checks, isolated tests, migrations, docs authoring, and troubleshooting.
---

Run commands from `weather_app`. See [Getting started](/docs/getting-started/) for Node/npm requirements
and environment setup.

## Command reference

| Command                | Purpose                                                       |
| ---------------------- | ------------------------------------------------------------- |
| `npm run dev`          | Express + Vite through Portless                               |
| `npm run build`        | Frontend type-check/build, then backend compilation           |
| `npm start`            | Serve compiled backend and frontend in production mode        |
| `npm run lint`         | ESLint with zero warnings allowed                             |
| `npm run format`       | Write Prettier formatting across the repository               |
| `npm test`             | Run backend Vitest tests                                      |
| `npm run test:watch`   | Watch backend tests                                           |
| `npm run doctor`       | Check the configured server's health and location list        |
| `npm run db:generate`  | Generate migrations from the Drizzle schema                   |
| `npm run db:migrate`   | Drizzle CLI migration (requires an uninstalled SQLite driver) |
| `npm run docs`         | Start the Astro documentation server                          |
| `npm run docs:build`   | Build static docs into `docs/dist`                            |
| `npm run docs:preview` | Preview the built documentation                               |
| `npm run reset`        | **Destructive:** remove the configured local database files   |

There is no root `typecheck` script. `npm run build` performs the application's TypeScript checks.
The docs build is separate and is not included in the application build.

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

Check links and Mermaid output in the running documentation site. A Markdown-only change does not
require the application test suite. Prefer formatting only changed files while unrelated work is
in progress; `npm run format` rewrites the whole repository.

## Tests and isolation

`vitest.config.ts` selects `backend/src/**/*.test.ts`, uses the Node environment and fork pool,
disables file parallelism, and sets `NODE_ENV=test` with silent logs.

| Test file                              | Coverage focus                                        |
| -------------------------------------- | ----------------------------------------------------- |
| `backend/src/server.test.ts`           | Health route and frontend-event validation            |
| `backend/src/routes/locations.test.ts` | CRUD, coordinate bounds, duplicates, refresh failures |
| `backend/src/weather.test.ts`          | Feed parsing, matching, nulls, caching, retries       |

Run a focused file:

```sh
npx vitest run backend/src/weather.test.ts
npx vitest run backend/src/routes/locations.test.ts
```

Route/server tests create a temporary database, set `DATABASE_PATH` **before dynamically importing**
the server/database module, and close the database before cleanup. `createApp` accepts
`serveFrontend: false`, `enableRequestLogging: false`, and an injected weather client, allowing
Supertest to exercise routes without Vite or real provider calls.

Provider tests stub `fetch`; use fixtures rather than relying on live network availability.
Do not point automated tests at the existing `backend/weather.db`.

There is no configured frontend test suite. Manually check adding, geolocation, duplicate handling,
selection, deletion, refresh, empty states, and the expanded map. For shared UI changes, also check
mobile layout, keyboard navigation, focus handling, and all nine application themes.

## Database migrations

1. Change `backend/src/schema.ts` and any affected provider/frontend contracts.
2. Update defaults and column/record mappings in `backend/src/db.ts`.
3. Run `npm run db:generate`.
4. Review and commit the generated SQL and metadata under `backend/drizzle`.

`npm run db:migrate` currently requires a SQLite driver package for Drizzle Kit (`better-sqlite3`
or `@libsql/client`). Neither is installed in this repository, so the command exits asking you to
install one. Do not add a driver unless you intend to use the Drizzle CLI. The backend itself
applies pending migrations automatically through `node:sqlite` when it starts.

To verify a migration, point `DATABASE_PATH` at a new disposable path and start the backend once
(for example with `npm run dev`), then stop it:

```powershell
$env:DATABASE_PATH = 'backend/data/migration-check.db'
npm run dev
Remove-Item Env:DATABASE_PATH
```

The backend creates the parent directory and applies the migrations on startup. Choose a new path
for each independent migration experiment. The Drizzle CLI reads `DATABASE_PATH` from its process
environment; its configuration does not load `.env` itself.

**Do not use `npm run reset` as a routine migration step.** It removes the configured database
and its WAL/SHM files, losing saved locations and snapshots. Stop the app and back up data before
any intentional reset.

## Documentation authoring

Pages live in `docs/src/content/docs/`. Each Markdown page needs frontmatter with a `title`;
`description` supplies page metadata. Its relative file path becomes the site route, and
`index.md` is the homepage.

`docs/src/content.config.ts` uses Starlight's docs loader and schema. The sidebar is explicitly
configured in `docs/astro.config.mjs`; add new pages there in a suitable section.
The existing `docs/agents/` files are contributor guidance outside the published content collection.

Mermaid is registered **before** Starlight. Use a fenced block:

````md
```mermaid
flowchart LR
    Browser["Browser"] --> API["Express API"]
    API --> DB[("SQLite")]
```
````

`astro-mermaid` transforms the fence and renders its diagram in the browser, with automatic
light/dark theme support. The docs config bundles Astro's `cookie` dependency during prerendering
to avoid resolving Express's incompatible version.

## Troubleshooting

| Symptom                              | What to check                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| `npm.ps1` is blocked in PowerShell   | Use `npm.cmd` / `npx.cmd`; do not change execution policy just for npm                |
| `node:sqlite` cannot be imported     | Use a supported Node.js version with built-in SQLite                                  |
| Doctor fails while the app is open   | Set `WEATHER_STARTER_URL` to the actual printed Portless URL                          |
| First refresh is slow or returns 502 | Inspect provider errors, network access, and rate limits                              |
| Snapshot seems unchanged             | Feed cache lasts 60 seconds; upstream timestamps may not change                       |
| Location is saved as Not refreshed   | Initial provider refresh failed; try Refresh later                                    |
| Location detection fails             | Check browser permissions, secure context, and supported bounds                       |
| Map background does not load         | Check access to `tile.openstreetmap.org` and use map Retry                            |
| Refresh finishes but still looks old | Inspect `/api/locations` and backend logs; refresh errors have no dedicated UI banner |

Logs default to `backend/logs/app.log` and stdout. A healthy `/health` response alone does not
prove that upstream weather requests work. See [backend behavior](/docs/architecture/backend/) for
timeouts and error handling.
