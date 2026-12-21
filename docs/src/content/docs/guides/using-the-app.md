---
title: Using the app
description: Manage saved locations, read weather snapshots, and use the map and themes.
---

## Saved locations and your browser session

Saved locations belong to an anonymous session for this browser. The app sets an HttpOnly session
cookie automatically on the first location request; there are no accounts to create or sign in to.
The same list returns when you revisit in the same browser while the session is valid. The session
expires after **90 days of inactivity** and is extended whenever you use location features.

- A different browser or browser profile gets its own separate list.
- Clearing cookies, using private browsing, or switching browsers starts a new anonymous list.
- There is no cross-device sync or recovery for a lost session.
- Duplicate-coordinate checks apply within your own list; another visitor can save the same place
  independently.
- Some legacy saved locations created before visitor ownership may be hidden from all browser
  lists. They are not assigned automatically.

## Add a location

1. Choose **Add Location** in the sidebar.
2. Search forecast areas by name, for example `Bish`, and choose a result such as **Bishan**. The
   clear button in the search field resets the query.
3. Choose **Add** and wait for the initial weather request.

Selecting a result fills the area's coordinates into the **Enter coordinates** mode, where you can
adjust them before saving. You can also choose **Enter coordinates** at any time to enter latitude
and longitude manually instead of searching. If the area is already saved, the app selects the
existing location and reports **Already saved: <area>** instead of creating a duplicate. Status and
feedback messages such as this one can be dismissed with their **X** button.

Manual coordinates must be within latitude **1.1–1.5** and longitude **103.6–104.1**, inclusive.
Saving exactly the same coordinate pair twice in your own list is rejected. Different coordinates
may share a forecast-area name and are still separate locations.

The backend saves the location before attempting its first weather refresh. A provider failure
can therefore leave a successfully saved location displaying **Not refreshed** and placeholder
values. Select it and try **Refresh** later.

## Use browser location

Choose **Use my location** and allow the browser's location request.

The app validates the detected coordinate, fetches forecast-area label points, and saves the
nearest area's coordinates—not the device's precise position.

- Reported accuracy of **1,000 metres or less** saves the matched area automatically.
- Accuracy **over 1,000 metres** asks you to choose **Add this area**, **Try again**, or **Cancel**.
- If that exact area coordinate is already saved, the app selects it instead of creating a
  duplicate.
- Permission denial, unsupported browsers, a 15-second timeout, invalid accuracy, or coordinates
  outside the supported bounds produce a message. You can still add a location manually.

Geolocation requires a browser context that permits it. Localhost origins normally work; if your
browser requires HTTPS, set `PORTLESS_HTTPS=1` in the launching shell and use the printed HTTPS
URL.

## Select and search

Click a location card to show its dashboard. Keyboard users can focus a card and press **Enter**
or **Space**.

Sidebar search filters the **saved list** by forecast-area name or condition, case-insensitively.
It is not a place-name lookup and does not fetch weather or add locations.

Locations are listed newest first. The first item is styled as **Home** / **My Location**; there
is no separately stored home preference, and this label does not prove the location came from
browser geolocation.

## Understand the dashboard

| Section                | Meaning                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| Current condition card | Two-hour forecast for the matched area, not a station observation  |
| Temperature            | Latest available reading from a nearby reporting station           |
| High / low             | General temperature range from the 24-hour forecast                |
| Forecast strip         | Regional periods from the 24-hour feed, not hourly observations    |
| Daily forecast         | Four-day provider outlook; the heading uses the returned day count |
| Air quality            | Nearest region's 24-hour PSI and one-hour PM2.5                    |
| UV                     | Latest nationwide index                                            |
| Wind                   | Nearby readings, displayed in km/h and degrees                     |
| Rainfall and humidity  | Nearby station readings in millimetres and percent                 |

`--`, `--°`, or an unavailable message indicates missing data; it is not a zero reading.
The **Updated** time comes from the two-hour forecast's timestamp and is formatted in your
browser's local timezone. It is not the time of every underlying metric.

## Refresh weather

Choose **Refresh** below the selected location's dashboard.

Only that location's saved snapshot is replaced. National feed responses are reused for 60 seconds,
so an immediate second refresh may return the same values. The app does not refresh on a timer
or on every page load.

### Refresh all outdated locations

A **Refresh All Locations** button appears above the location list whenever at least one saved
location is outdated. A location is outdated when its snapshot is older than 30 minutes, has never
been refreshed, or has a missing or invalid timestamp. The button disappears once every saved
location has a fresh snapshot.

Choosing **Refresh All Locations** refreshes only the outdated locations, using the same per-location
refresh request for each one. The selected location's **Refresh** button is disabled while this runs.
If some locations fail to refresh, the successful ones are still updated and an inline feedback
message reports the partial failure; the message can be dismissed with its **X** button.

A cold refresh may be slower because the backend requests 11 feeds. Each HTTP 429 response is
retried once after 10 seconds. If a provider request still fails, the previous snapshot remains.
See [provider behavior](/docs/architecture/backend/#caching-timeouts-and-retries).

## Explore the map

The dashboard map shows all saved coordinates with temperature pins. Expand it to enable pan,
zoom, keyboard controls, and pin selection. **Show all locations** refits the map. Choose
**Close** or press **Escape** to return to the dashboard.

The map does not create locations. Continue using the sidebar form or geolocation flow.
If all requested tiles fail, a retry message appears; saved pins remain available.

## Delete a location

Use the cross button on its sidebar card (tooltip **Delete location**; accessible label
**Delete <area>**). Deletion is immediate, without a confirmation dialog, and removes both the
coordinate and its saved snapshot.

If you delete the selected location, the dashboard falls back to the first remaining location.
Deleting the last one returns to the empty dashboard. You can add deleted coordinates again, but
their previous snapshot is not restored.

## Open the documentation

Choose **Docs** in the app header, beside the **Theme** selector, to open the documentation at
`/docs/`. The documentation is shared by all visitors, does not read or set your location session
cookie, and includes a **Back to app** link to return to the dashboard. It works with keyboard
focus and on mobile layouts across the available themes.

## Change the theme

Use the **Theme** selector in the app header. The nine choices are Apple, Cloud Nine, Midnight
Observatory, Tropical Modern, Aurora Glass, Coastal Calm, Radar Room, Soft Clay, and Metro Weather.

The choice is saved in this browser's local storage. It does not change weather data or synchronize
to other browsers. The documentation site's light/dark selector is independent.
