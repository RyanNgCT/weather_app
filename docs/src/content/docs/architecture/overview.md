---
title: System overview
description: Runtime boundaries, source layout, and the saved-snapshot request lifecycle.
---

Weather Starter has one Express application, a browser-rendered React dashboard, and a local
SQLite database. The backend is the only component that calls weather APIs or accesses SQLite.
The browser separately loads map tiles from OpenStreetMap.

## Runtime architecture

```mermaid
flowchart TB
    subgraph Client["Browser"]
        UI["React dashboard"]
    end

    subgraph Node["Node.js application"]
        Express["Express"]
        Weather["Weather client and cache"]
        Express --> Weather
    end

    UI <-->|"/api"| Express
    Express <-->|"Locations and snapshots"| SQLite[("SQLite file")]
    Weather --> Provider["data.gov.sg feeds"]
    UI --> Tiles["OpenStreetMap tiles"]
```

The diagram groups implementation details by responsibility:

- **Frontend:** React context manages state, HTTP helpers use relative `/api` requests, and theme
  preferences stay in browser local storage. See [Frontend and themes](/docs/architecture/frontend/).
- **Weather client:** `SingaporeWeatherClient` includes the 60-second feed cache and calls both
  provider hosts: ten feeds on `api-open.data.gov.sg` and the four-day forecast on
  `api.data.gov.sg`. See [Provider feeds](/docs/architecture/backend/#provider-feeds).
- **Persistence and logging:** Express accesses the local SQLite file through Drizzle helpers.
  SQLite is not a separate database server. Pino records requests and application events,
  including frontend interactions sent to `/api/logs`; logging is omitted from the diagram.

There is no authentication layer, background refresh worker, weather-history store, or separate
forecast endpoint. The location response includes the full saved snapshot.

## Development and production

```mermaid
flowchart LR
    subgraph Dev["Development: npm run dev"]
        DevBrowser["Browser"] --> Proxy["Portless proxy"]
        Proxy --> DevExpress["Express + Vite middleware"]
    end

    subgraph Prod["Production: npm start after build"]
        ProdBrowser["Browser"] --> ProdExpress["Express + built frontend"]
    end
```

Both modes serve the API and frontend from Express, using same-origin `/api` requests.
In development, Portless forwards to an assigned local port and Vite middleware shares the Express
process; a standalone frontend dev server is not the normal application entry point.
In production, Express listens on `PORT` or `3000`, serves `frontend/dist`, and uses `index.html`
as its frontend fallback.

The Astro documentation site runs separately with `npm run docs` and builds to `docs/dist`.
It is not mounted by the Express server.

## Manual refresh lifecycle

Refreshing an existing location assembles a complete snapshot **before saving it**. The weather
client handles both caching and provider requests; a warm cache can satisfy the refresh without
contacting data.gov.sg.

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant API as Backend
    participant DB as SQLite
    participant Weather as Weather client

    UI->>API: POST /api/locations/:id/refresh
    API->>DB: Read selected location
    DB-->>API: Saved location
    API->>Weather: Get snapshot for coordinates
    alt Snapshot assembled successfully
        Weather-->>API: Complete snapshot
        API->>DB: Replace saved snapshot
        DB-->>API: Updated location
        API-->>UI: 200 updated location
    else Provider failure
        Weather-->>API: WeatherProviderError
        Note over DB: Previous snapshot remains unchanged
        API-->>UI: 502 detail error
    end
```

Opening the dashboard reads saved locations without fetching weather. After a successful refresh,
the frontend requests the location list again to synchronize its state; those read-only steps are
omitted from the diagram.

Creation first inserts a placeholder, then attempts weather retrieval. A `WeatherProviderError`
after insertion still returns **201** with the saved placeholder. Missing-location **404** responses
and unexpected **500** errors are covered in the [HTTP API reference](/docs/reference/api/).

## Source map

| Path                              | Responsibility                                         |
| --------------------------------- | ------------------------------------------------------ |
| `backend/src/server.ts`           | Express factory, health/log routes, frontend serving   |
| `backend/src/routes/locations.ts` | Location CRUD, area lookup, refresh orchestration      |
| `backend/src/weather.ts`          | Feed retrieval, cache, matching, snapshot assembly     |
| `backend/src/db.ts`               | SQLite initialization, migrations, record mappings     |
| `backend/src/schema.ts`           | Drizzle table and stored snapshot contract             |
| `frontend/src/api.ts`             | Same-origin HTTP helpers and interaction logging       |
| `frontend/src/state/store.tsx`    | Locations, selection, pending actions, errors          |
| `frontend/src/state/theme.tsx`    | Theme registry and local-storage preference            |
| `frontend/src/components/`        | Sidebar, dashboard, forecasts, metrics, map            |
| `scripts/`                        | Development, production, health-check, reset launchers |

Read more about the [backend](/docs/architecture/backend/), [frontend](/docs/architecture/frontend/), and
[stored data](/docs/reference/data-model/).
