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

Basic weather access works without an API key. If you do not already have a `.env` file, copy
`.env.example` to `.env` and optionally set `WEATHER_API_KEY`. The backend loads `.env` through
`dotenv/config`.

| Variable              | Default                        | Purpose                                        |
| --------------------- | ------------------------------ | ---------------------------------------------- |
| `WEATHER_API_KEY`     | Unset                          | Sends `x-api-key` to the weather provider      |
| `DATABASE_PATH`       | `backend/weather.db`           | SQLite path, relative to the working directory |
| `PORT`                | `3000` outside Portless        | Express port; Portless supplies its own port   |
| `PORTLESS_PORT`       | `1355`                         | Local development proxy port                   |
| `PORTLESS_HTTPS`      | `0`                            | Enable HTTPS in Portless when set to `1`       |
| `WEATHER_STARTER_URL` | `http://127.0.0.1:3000`        | Target URL for `npm run doctor`                |
| `LOG_LEVEL`           | `info` (`silent` during tests) | Pino log level                                 |
| `LOG_FILE_PATH`       | `backend/logs/app.log`         | Backend log file                               |

The development launcher and doctor script do **not** load `.env` themselves, so export
`PORTLESS_PORT`, `PORTLESS_HTTPS`, and `WEATHER_STARTER_URL` in your shell before running them.
The backend started by `npm run dev` does load `.env` through `dotenv/config`. The Drizzle CLI
does not load `.env`, so export `DATABASE_PATH` in your shell when invoking it directly.

Keep API keys in the backend environment, not frontend source or `VITE_*` variables. Do not commit
your `.env` file.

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

Database initialization creates the SQLite file and applies migrations automatically. Start with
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

Open the printed Astro URL, normally `http://localhost:4321`. The docs server is separate from
the weather app and does not need a database or weather API key.

## Run the production build locally

```sh
npm run build
npm start
```

The build type-checks and bundles the frontend into `frontend/dist`, then compiles the backend
into `backend/dist`. The start script sets `NODE_ENV=production`; Express serves the built
frontend and API at `http://127.0.0.1:3000` by default, without Portless.

Continue with the [app guide](/docs/guides/using-the-app/) or [development reference](/docs/development/).
