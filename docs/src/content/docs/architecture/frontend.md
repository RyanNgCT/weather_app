---
title: Frontend and themes
description: React composition, state and HTTP flow, geolocation, maps, and styling.
---

## Application composition

`frontend/src/main.tsx` loads the shared stylesheet, local font packages, and theme styles, then
mounts `App` inside React Strict Mode. `App` nests `StoreProvider` inside `ThemeProvider`.
The diagram groups these providers and the dashboard's content rather than listing every component.

```mermaid
flowchart TB
    Providers["App providers: theme and location state"] --> Layout["Layout"]
    Layout --> Sidebar["Sidebar"]
    Layout --> Dashboard["Selected location dashboard"]
    Dashboard --> Forecasts["Conditions and forecasts"]
    Dashboard --> Map["Map"]
    Dashboard --> Metrics["Metrics"]
```

The groups map to these components:

- **Layout** also renders the header's **Docs** link targeting `/docs/`, beside the `ThemeSelector`.
  The link uses the shared theme styling and keyboard focus treatment.
- **Sidebar** contains `AddLocationForm`, `UseMyLocation`, the `RefreshAllLocations` bulk-refresh
  control, and the `SidebarCard` list. `AddLocationForm` includes a clear button for its area search;
  status messages in the sidebar forms use a shared dismiss button.
- **Selected location dashboard** is `Hero`. It renders `ConditionCard`, `HourlyStrip`, and
  `TenDayForecast` for conditions and forecasts, `MapCard` for the map, and `TileGrid` for metrics.
  With no selected location, it shows an empty-state message and the map.

Despite their names, `HourlyStrip` displays **24-hour regional periods**, and `TenDayForecast`
renders the returned daily list from the **four-day** feed. Neither component invents hourly
observations or ten days of forecast data.

## State and HTTP boundary

`frontend/src/state/store.tsx` owns:

- Saved `locations` and the effective selected location ID.
- Loading and add-form state.
- IDs of the location currently being refreshed or deleted, plus whether a bulk refresh is running.
- The last action/load error.
- `create`, `createArea`, `refresh`, `refreshAll`, and `remove` actions.

On mount, the store fetches `/api/locations` and selects the first record when available. That first
request resolves the anonymous visitor session cookie. `create` and `createArea` await the shared
initial load before sending a create request so a fast add cannot race into a different session.
Selection falls back to the first remaining location if the chosen ID no longer exists. Selection
is not persisted to local storage.

Create and refresh synchronize the list with a follow-up GET. Delete removes the returned-success
record locally; on failure it attempts to resynchronize and rethrows so the card can show an error.
`createArea` selects an existing exact coordinate match and can recover from a 409 caused by
another tab saving the same area in the same visitor session.

`refreshAll` refreshes only outdated locations. It sends concurrent `POST /api/locations/:id/refresh`
requests through `Promise.allSettled`, reloads the list once afterward, and reports how many
refreshes succeeded or failed. While it runs, single-location refresh is disabled.

`frontend/src/api.ts` keeps all application requests relative to `/api`. Same-origin `fetch()` sends
the HttpOnly session cookie automatically, so the frontend stores no visitor token. Its helper
parses JSON, returns `null` for 204, and throws `ApiRequestError` with an HTTP status and the
server's `detail` message for non-success responses.

The store's `error` state is not currently rendered as a global dashboard alert. Creation and
deletion have component-level error messages, geolocation has a live status message, and the
bulk-refresh control shows inline partial-failure feedback. Explicit single-location refresh
failures retain the current data but do not have a dedicated visible error banner. Do not rely on
one when diagnosing refresh behavior.

`logInteraction` posts action events with `keepalive: true`; network rejection is ignored so logging
does not block UI actions.

## Freshness and bulk refresh

`frontend/src/freshness.ts` owns staleness rules. `isLocationOutdated` marks a location outdated
when its `source` is `not-refreshed`, its `observed_at` is missing or unparseable, or `observed_at`
is more than 30 minutes old. `useNow` ticks every minute so freshness is re-evaluated as snapshots
age.

`RefreshAllLocations` reads that helper and renders only while at least one location is outdated.
It shows a spinning progress state during the run and an inline, dismissible message when some
locations could not be refreshed (successful refreshes are kept).

## Browser geolocation

`frontend/src/location.ts` wraps the browser Geolocation API with high accuracy, no cached
position, and a 15-second timeout. It validates forecast-area candidates and ranks them using a
great-circle distance comparison.

```mermaid
flowchart LR
    Position["Detect browser position"] --> Match["Match nearest forecast area"]
    Match --> Accuracy{"Accuracy over 1000 metres?"}
    Accuracy -->|Yes| Confirm["Confirm approximate area"]
    Accuracy -->|No| Save["Save or select existing location"]
    Confirm -->|Add this area| Save
```

Before matching, the app checks the supported Singapore bounds and requires finite, nonnegative
accuracy. It then requests `/api/forecast-areas` and matches the nearest valid label point.
Permission, timeout, validation, and lookup failures show a message; the manual-entry flow remains
available. These error paths are omitted from the diagram.

Accuracy over 1,000 metres requires confirmation; users can instead retry or cancel. `createArea`
selects an exact saved coordinate match or creates the area with `POST /api/locations`, including
the duplicate-conflict recovery described above.

`UseMyLocation` guards against duplicate in-flight actions with a busy ref. An attempt counter
ignores stale results after cancellation or unmount; cancellation does not abort the native
browser position request itself. Low-accuracy confirmation moves keyboard focus to the confirmation
button.

## Map behavior

`MapCard.tsx` uses React Leaflet and OpenStreetMap tiles. The compact map is non-interactive and
fits saved coordinates; expansion creates an interactive map in a native modal dialog through a
React portal.

- Pins show formatted temperatures and use the shared selected location.
- In expanded mode, clicking a pin or using its keyboard controls changes selection.
- A resize observer refits the viewport when the container or coordinate list changes.
- Weather refreshes and selection changes do not themselves reset the map viewport.
- **Show all locations** refits the expanded view.
- The dialog manages focus and body scrolling, including Escape-to-close and focus restoration.
- Complete tile-load failure shows a retry control without discarding saved pins.

Map interactions do not call an endpoint to create locations.

## Theme system

`frontend/src/state/theme.tsx` registers nine themes. Apple is the default; unknown or unavailable
stored preferences fall back to it.

| Theme ID               | Display name         |
| ---------------------- | -------------------- |
| `apple`                | Apple                |
| `cloud-nine`           | Cloud Nine           |
| `midnight-observatory` | Midnight Observatory |
| `tropical-modern`      | Tropical Modern      |
| `aurora-glass`         | Aurora Glass         |
| `coastal-calm`         | Coastal Calm         |
| `radar-room`           | Radar Room           |
| `soft-clay`            | Soft Clay            |
| `metro-weather`        | Metro Weather        |

The provider sets `document.documentElement.dataset.theme` and stores the ID under
`weather-starter.theme`. Storage errors are caught so theme selection remains usable.

Apple's baseline styling lives in `frontend/src/index.css` and component styles. Additional styles
live in `frontend/src/themes/`, scoped by `:root[data-theme='...']`. To add a theme, register it in
`state/theme.tsx`, import its stylesheet and fonts in `main.tsx`, and reuse the existing CSS
variables and `weather-*` hooks.

The docs site's light/dark setting is separate from application themes.

## Display formatting

The UI rounds valid temperatures and shows placeholders for missing/non-finite values. Time
formatting uses the browser's locale and timezone. The wind tile converts the API's knots to km/h
with a factor of **1.852**; stored and serialized wind speed remains in knots.

Condition icons are selected from forecast text in `components/condition.ts`, prioritizing thunder,
rain, and wind before cloud/fair categories. Icons are presentation logic, not additional provider
readings.
