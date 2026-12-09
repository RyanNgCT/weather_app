# Backend and API behavior

Read when changing routes, weather-provider integration, or snapshot behavior.

## Entry points

- `backend/src/server.ts` exports `createApp` and mounts `/api/*` routes. It also serves Vite middleware in development and static frontend output in production.
- `backend/src/routes/locations.ts` handles location CRUD and refresh. `backend/src/weather.ts` owns provider requests, parsing, caching, and geographic matching. Persistence is covered in [database guidance](database.md).
- Use the existing Pino logger for backend events.

## Location and snapshot contracts

- Listing locations reads SQLite without fetching weather.
- Creation saves the location, then attempts a refresh. A `WeatherProviderError` during that refresh still returns the saved location with status 201.
- Explicit refresh returns 502 for provider failures and retains the previous snapshot. Assemble all provider data before saving an updated snapshot.
- Location creation accepts Singapore coordinates only: latitude 1.1-1.5 and longitude 103.6-104.1. Duplicate coordinates return 409; invalid coordinates return 422.
- Retain the error-response shape `{ detail: string }`. Deletion returns 204 on success and 404 for missing locations or malformed IDs.

## Weather-provider integration

- Feed responses are cached for 60 seconds. A rate-limit response is retried once after 10 seconds.
- Most feeds use `api-open.data.gov.sg/v2/real-time/api`; the four-day forecast uses `api.data.gov.sg/v1/environment/4-day-weather-forecast`. Parse their different response shapes separately.
- Match forecasts to the nearest area, station readings to the nearest station that reported a value, and regional readings to the nearest region.
- Keep snapshot units explicit: temperature in Celsius, humidity in percent, rainfall in millimetres, wind speed in knots, and wind direction in degrees.
- Use [backend testing patterns](testing.md) when changing these contracts.
