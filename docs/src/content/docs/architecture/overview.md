---
title: System overview
description: Runtime boundaries, source layout, and the saved-snapshot request lifecycle.
---

Weather Starter has one Express application, a browser-rendered React dashboard, the built
Astro/Starlight documentation, and a database selected at startup: Turso in hosted deployments or a
local SQLite file in development. The backend is the only component that calls weather APIs or
accesses the database. The browser separately loads map tiles from OpenStreetMap.

## Runtime architecture

```mermaid
flowchart TB
    subgraph Client["Browser"]
        UI["React dashboard at /"]
        DocsUI["Astro docs at /docs/"]
    end

    subgraph Container["Express application (one container in production)"]
        Express["Express"]
        Docs["docs/dist static files"]
        Weather["Weather client and cache"]
        Express --> Docs
        Express --> Weather
    end

    UI <-->|"Same-origin /api requests + session cookie"| Express
    DocsUI --> Docs
    Express <-->|"Visitors, locations, snapshots"| DB[("Turso or local SQLite")]
    Weather --> Provider["data.gov.sg feeds"]
    UI --> Tiles["OpenStreetMap tiles"]
```

The diagram groups implementation details by responsibility:

- **Frontend:** React context manages state, HTTP helpers use relative `/api` requests, and theme
  preferences stay in browser local storage. See [Frontend and themes](/docs/architecture/frontend/).
- **Documentation:** Astro builds to `docs/dist` under the `/docs` base path. Express redirects
  `/docs` to `/docs/`, serves the static docs, and returns a docs-specific 404 for missing docs
  pages rather than falling through to the dashboard. See [Backend and weather provider](/docs/architecture/backend/).
- **Weather client:** `SingaporeWeatherClient` includes the 60-second feed cache and calls both
  provider hosts: ten feeds on `api-open.data.gov.sg` and the four-day forecast on
  `api.data.gov.sg`. See [Provider feeds](/docs/architecture/backend/#provider-feeds).
- **Persistence and sessions:** `backend/src/dbConfig.ts` selects the local SQLite or Turso
  adapter in `backend/src/dbAdapter.ts`, and Express accesses data through Drizzle helpers. Turso is
  a remote hosted database; local SQLite is a file, not a separate server. Pino records requests and
  application events, including frontend interactions sent to `/api/logs`; logging is omitted from
  the diagram.

There is no account or sign-in layer, background refresh worker, weather-history store, or separate
forecast endpoint. Location APIs instead use anonymous per-browser session cookies so each visitor
sees only its own saved locations. The location response includes the full saved snapshot.

## Development and production

```mermaid
flowchart LR
    subgraph Dev["Development: npm run dev"]
        DevBrowser["Browser"] --> Proxy["Portless proxy"]
        Proxy --> DevExpress["Express + Vite middleware"]
        DevExpress --> DevDB[("Local SQLite")]
    end

    subgraph Prod["Production: container / npm start"]
        ProdBrowser["Browser"] --> ProdExpress["Express on 0.0.0.0:PORT"]
        ProdExpress --> ProdStatic["frontend/dist + docs/dist"]
        ProdExpress --> ProdDB[("Turso, or local SQLite if unconfigured")]
    end
```

Both modes serve the API and frontend from Express, using same-origin `/api` requests.
In development, Portless forwards to an assigned local port and Vite middleware shares the Express
process; a standalone frontend dev server is not the normal application entry point. Local
development and tests auto-apply database migrations.

In production, Express listens on `PORT` or `3000` on `0.0.0.0`, serves `frontend/dist`, serves
`docs/dist` at `/docs/`, and uses `index.html` as its frontend fallback. The production container
bundles the app, docs, and migration files in one image; `vercel.json` declares the Container
runtime in region `sin1`. Startup verifies the expected database schema instead of applying
migrations; operators run the hosted migration before deploying. On `SIGTERM` or `SIGINT`, the
server drains in-flight requests and closes the database adapter. See
[Deployment and operations](/docs/deployment/).

The standalone Astro dev server remains available with `npm run docs` at
`http://localhost:4321/docs/` for authoring documentation, but the built docs are mounted by
Express in production.

## Anonymous session and ownership flow

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant API as Express /api/locations
    participant DB as Turso or SQLite

    UI->>API: First GET /api/locations (no cookie)
    API->>DB: Insert visitor with hashed random token
    API-->>UI: Set-Cookie (HttpOnly session) + empty list
    UI->>API: POST /api/locations (same-origin + cookie)
    API->>API: Same-origin check, resolve visitor
    API->>DB: Insert row with visitor_id
    DB-->>API: Saved location
    API-->>UI: 201 location (Cache-Control: private, no-store)
```

- The frontend waits for its initial `/api/locations` request to settle before allowing location
  creation, so the first visitor session is established before any create request.
- Session cookies are read and set only by location APIs. Health, frontend logs, forecast areas,
  and docs are shared and do not create sessions.
- Every read, refresh, update, and delete scopes its database condition to the resolved visitor ID.
  Another visitor's ID behaves as missing (**404**). Duplicate coordinates are rejected (**409**) only
  within one visitor's list.
- Visitor-specific responses send `Cache-Control: private, no-store`, and state-changing requests
  from another browser origin return **403**. No permissive CORS is configured.
- Raw tokens never appear in logs; Pino redacts `cookie`, `authorization`, `x-api-key`, and
  `set-cookie` headers.

## Manual refresh lifecycle

Refreshing an existing location checks ownership, assembles a complete snapshot **before saving
it**, and filters the write by visitor ownership. The weather client handles both caching and
provider requests; a warm cache can satisfy the refresh without contacting data.gov.sg.

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant API as Backend
    participant DB as Turso or SQLite
    participant Weather as Weather client

    UI->>API: POST /api/locations/:id/refresh
    API->>DB: Read location by id AND visitor_id
    DB-->>API: Saved location (or missing/not owned)
    API->>Weather: Get snapshot for coordinates
    alt Snapshot assembled successfully
        Weather-->>API: Complete snapshot
        API->>DB: Replace snapshot for id AND visitor_id
        DB-->>API: Updated location
        API-->>UI: 200 updated location
    else Provider failure
        Weather-->>API: WeatherProviderError
        Note over DB: Previous snapshot remains unchanged
        API-->>UI: 502 detail error
    end
```

A missing or unowned location returns **404** before the provider is called, so unauthorized
refreshes do not spend provider requests. Opening the dashboard reads the visitor's saved locations
without fetching weather. After a successful refresh, the frontend requests the location list again
to synchronize its state; those read-only steps are omitted from the diagram.

Creation first inserts a placeholder owned by the visitor, then attempts weather retrieval. A
`WeatherProviderError` after insertion still returns **201** with the saved placeholder.
Missing-location **404** responses, cross-origin **403** responses, and unexpected **500** errors
are covered in the [HTTP API reference](/docs/reference/api/).

## Source map

| Path                                | Responsibility                                                        |
| ----------------------------------- | --------------------------------------------------------------------- |
| `backend/src/server.ts`             | Express factory, health/log/docs/API routing, frontend serving        |
| `backend/src/routes/locations.ts`   | Visitor-scoped location CRUD, area lookup, refresh orchestration      |
| `backend/src/visitors.ts`           | Session cookies, token hashing, sliding expiry, expired-visitor prune |
| `backend/src/sameOrigin.ts`         | Browser same-origin checks for mutations                              |
| `backend/src/weather.ts`            | Feed retrieval, cache, matching, snapshot assembly                    |
| `backend/src/db.ts`                 | Ownership-scoped persistence helpers and record mappings              |
| `backend/src/dbConfig.ts`           | Local/Turso environment validation and selection                      |
| `backend/src/dbAdapter.ts`          | Local SQLite and Turso adapters, migration runner                     |
| `backend/src/schemaVerification.ts` | Production schema verification against bundled migrations (read-only) |
| `backend/src/migrate.ts`            | Explicit migration CLI including `--hosted`                           |
| `backend/src/claimLegacy.ts`        | Explicit legacy-row ownership claim CLI                               |
| `backend/src/logger.ts`             | Redacted Pino logging to stdout/file                                  |
| `backend/src/shutdown.ts`           | Graceful `SIGTERM`/`SIGINT` drain and database close                  |
| `backend/src/schema.ts`             | Drizzle tables and stored snapshot contract                           |
| `frontend/src/api.ts`               | Same-origin HTTP helpers and interaction logging                      |
| `frontend/src/state/store.tsx`      | Locations, selection, pending actions, initial-load session guard     |
| `frontend/src/state/theme.tsx`      | Theme registry and local-storage preference                           |
| `frontend/src/components/`          | Sidebar, header Docs link, dashboard, forecasts, metrics, map         |
| `docs/`                             | Astro/Starlight source, sidebar config, and `docs/dist` build output  |
| `scripts/`                          | Development, production, health-check, reset launchers                |

Read more about the [backend](/docs/architecture/backend/), [frontend](/docs/architecture/frontend/),
[stored data](/docs/reference/data-model/), and [deployment](/docs/deployment/).
