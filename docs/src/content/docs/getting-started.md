---
title: Getting started
description: Install dependencies and run Weather Starter and its documentation locally.
---

Run all commands from the **`weather_app` repository root**, not from `frontend`, `backend`, or
`docs`. The frontend and backend are npm workspaces with one root lockfile; documentation
dependencies are installed at the root too.

## Prerequisites

- **Node.js 24** is recommended. The backend imports `node:sqlite`, and the installed Astro 7
  release requires Node.js **22.23.4 or later**.
- **npm 9.6.5 or later** for the installed Astro release.
- Internet access for dependency installation, weather requests, and OpenStreetMap tiles.

Check your tools:

```sh
node --version
npm --version
```

On Windows, if PowerShell blocks `npm.ps1`, use `npm.cmd` and `npx.cmd` in place of `npm` and `npx`.

## Install

```sh
npm install
```

For a clean install using the committed lockfile, use `npm ci` instead.

## Optional configuration

Basic weather access works without an API key, and local development uses local SQLite by default.
If you do not already have a `.env` file, copy `.env.example` to `.env`. `.env.example` lists
local options (`WEATHER_API_KEY`, Portless settings, and optional `DATABASE_PATH`); add hosting
variables from the table below to `.env` or the hosting environment when needed. The backend,
migration commands, and legacy-claim command load `.env` through `dotenv/config`.

| Variable                  | Default                                                      | Purpose                                               |
| ------------------------- | ------------------------------------------------------------ | ----------------------------------------------------- |
| `WEATHER_API_KEY`         | Unset                                                        | Sends `x-api-key` to the weather provider             |
| `NODE_ENV`                | Unset locally; `production` via `start`                      | Enables production verification and cookie attributes |
| `PORT`                    | `3000` outside Portless                                      | Express port; Portless supplies its own port          |
| `DATABASE_PATH`           | `backend/weather.db`                                         | Local SQLite path when Turso is not configured        |
| `TURSO_DATABASE_URL`      | Unset                                                        | Hosted Turso database URL (`libsql://` or `https://`) |
| `TURSO_AUTH_TOKEN`        | Unset                                                        | Hosted Turso credential; required alongside the URL   |
| `DATABASE_REQUIRE_REMOTE` | Unset/false                                                  | Set `true` to fail when Turso is not configured       |
| `PORTLESS_PORT`           | `1355`                                                       | Local development proxy port                          |
| `PORTLESS_HTTPS`          | `0`                                                          | Enable HTTPS in Portless when set to `1`              |
| `WEATHER_STARTER_URL`     | `http://127.0.0.1:3000`                                      | Target URL for `npm run doctor`                       |
| `LOG_LEVEL`               | `info` (`silent` during tests)                               | Pino log level                                        |
| `LOG_FILE_PATH`           | `backend/logs/app.log`; `/tmp/weather-app.log` in production | Backend log file                                      |
| `WEATHER_VISITOR_TOKEN`   | Unset                                                        | Optional visitor token for `db:claim-legacy` only     |

Database configuration rules:

- Neither Turso variable set: local SQLite at `DATABASE_PATH` or `backend/weather.db`.
- Both `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` set: use Turso.
- Only one Turso variable set: fail with a configuration error.
- `DATABASE_REQUIRE_REMOTE=true` without Turso: fail; there is no local fallback.
- `NODE_ENV=test` with either hosted credential set: fail; tests must stay local.

The development launcher and doctor script do **not** load `.env` themselves, so export
`PORTLESS_PORT`, `PORTLESS_HTTPS`, and `WEATHER_STARTER_URL` in your shell before running them.
The backend started by `npm run dev`, the Drizzle Kit CLI (`npm run db:generate`, through its
bundled `dotenv/config`), and the migration/claim commands (`db:migrate`, `db:migrate:hosted`, and
`db:claim-legacy`) load `.env` from the working directory. Already-set process environment
variables take precedence.

Keep API keys and database credentials in the backend environment, not frontend source or `VITE_*`
variables. Never commit your `.env` file, and never use production Turso credentials for previews or
local tests.

## Start the application

```sh
npm run dev
```

Open the URL printed by Portless, normally:

```text
http://weather-starter.localhost:1355
```

The launcher runs `tsx watch backend/src/server.ts` through Portless. Express handles the API and
embeds Vite middleware for the React app. You do not need to start a second frontend server or
configure a cross-origin API URL.

Local database initialization creates the SQLite file and applies pending migrations automatically.
Requests to location APIs create an anonymous browser session; the first visit starts with an empty
saved-location list. Start with
[Add a location](/docs/guides/using-the-app/#add-a-location) to save your first coordinate.

## Verify the running app

For the default Portless URL, in PowerShell:

```powershell
$env:WEATHER_STARTER_URL = 'http://weather-starter.localhost:1355'
npm run doctor
```

Or in a POSIX shell:

```sh
WEATHER_STARTER_URL=http://weather-starter.localhost:1355 npm run doctor
```

Doctor checks `/health` and `/api/locations`. It does not refresh weather or verify the external
provider. If the app is running directly on `http://127.0.0.1:3000`, no URL override is needed.

## Start the documentation

In a separate terminal:

```sh
npm run docs
```

Open the printed Astro URL, normally `http://localhost:4321/docs/`. Documentation is served under
the `/docs` base path, so paths without `/docs/` will not resolve. The docs dev server is separate
from the weather app and does not need a database or weather API key. The built docs include a
**Back to app** link to `/`; when previewing docs alone that link targets the separate docs origin.

## Run the production build locally

```sh
npm run build
npm run docs:build
npm start
```

`npm run build` type-checks and bundles the frontend into `frontend/dist`, then compiles the backend
into `backend/dist`. `npm run docs:build` produces `docs/dist`. The start script sets
`NODE_ENV=production`; Express listens on `0.0.0.0:3000` by default (configurable with `PORT`) and
serves the built React app at `/`, the API at `/api/*`, `/health`, and the documentation at
`/docs/` (with `/docs` redirecting to `/docs/`). Locally it is reachable at
`http://127.0.0.1:3000`, without Portless.

In production mode, startup **verifies** the database schema instead of applying migrations. Against
a fresh local SQLite database, run `npm run db:migrate` first with the same `DATABASE_PATH`/`.env`
configuration; a database already migrated during `npm run dev` passes verification. If the schema
is missing, pending, or drifted, startup fails with a clear error pointing to the migration command.
Production mode also uses the production session cookie attributes described in
[Deployment and operations](/docs/deployment/#anonymous-sessions-and-ownership).

For container packaging, Vercel deployment, hosted Turso migrations, and rollback, see
[Deployment and operations](/docs/deployment/).

Continue with the [app guide](/docs/guides/using-the-app/) or [development reference](/docs/development/).
