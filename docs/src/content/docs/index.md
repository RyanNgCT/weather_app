---
title: Weather Starter docs
description: Run, use, and develop the Singapore weather dashboard.
---

Weather Starter is a TypeScript dashboard for saved Singapore locations and their latest weather
snapshots. An Express backend combines data.gov.sg forecasts and readings, saves them in SQLite,
and serves a React frontend.

:::caution[Disclaimer]
This documentation site has been generated with GPT Sol. Do use the advice presented here with caution.
:::

## Start here

- [Getting started](/docs/getting-started/): install dependencies and run the app and docs locally.
- [Using the app](/docs/guides/using-the-app/): add locations, refresh weather, and explore the map.
- [System architecture](/docs/architecture/overview/): understand the runtime and snapshot lifecycle.
- [HTTP API](/docs/reference/api/): request bodies, response shapes, and error behavior.
- [Development](/docs/development/): commands, tests, database migrations, and documentation changes.

## At a glance

```mermaid
flowchart LR
    Browser["React dashboard"] -->|"Same-origin /api requests"| Server["Express"]
    Server <-->|"Saved locations and snapshots"| DB[("SQLite")]
    Server -->|"Create or manual refresh"| Provider["data.gov.sg feeds"]
    Browser -->|"Map tiles"| Tiles["OpenStreetMap"]
```

| Layer         | Implementation                                        |
| ------------- | ----------------------------------------------------- |
| Frontend      | React 18, Vite, Tailwind CSS, Leaflet / React Leaflet |
| Backend       | Express 4 and TypeScript on Node.js                   |
| Persistence   | Node's built-in SQLite API with Drizzle ORM           |
| Local app URL | Portless proxy with a named `.localhost` URL          |
| Documentation | Astro Starlight with `astro-mermaid`                  |

## What the app does

- Saves coordinates within latitude **1.1–1.5** and longitude **103.6–104.1**, inclusive.
- Adds locations manually or matches browser geolocation to the nearest forecast-area label point.
- Displays a two-hour area forecast, station readings, UV, air quality, regional forecast periods,
  and a four-day outlook.
- Shows saved locations on an expandable map and supports nine visual themes.

## Important behavior

**Saved snapshots, not continuous polling.** Opening the dashboard reads saved data. Creating a
location attempts an initial refresh; subsequent refreshes are manual. Successful national feed
responses are cached in memory for 60 seconds.

**Failures preserve data.** If the initial weather request fails with a provider error, the location
is still saved. A failed explicit refresh returns an error and keeps the previous snapshot.

**Latest state only.** Each location has one snapshot, replaced by a successful refresh. The app
does not store weather history or provide historical charts.

**Local starter, not a multi-user service.** There are no accounts or per-user location lists, and
the server listens on the loopback interface. Review authentication and deployment requirements
before exposing it beyond local use.
