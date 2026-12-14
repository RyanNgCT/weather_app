# Development and local runtime

Read when setting up dependencies, running the app, or diagnosing local tooling.

- `frontend` and `backend` are npm workspaces sharing the root `package-lock.json`. Install dependencies from the repository root and include intentional lockfile changes with dependency changes.
- Use Node with built-in `node:sqlite` support; the backend imports it directly.
- `npm run dev` starts one Express process with Vite middleware through Portless. Open the printed URL, normally `http://weather-starter.localhost:1355`.
- `npm start` serves the compiled backend and `frontend/dist` in production mode; run the root build first.
- `.env.example` documents optional `WEATHER_API_KEY`, Portless settings, and `DATABASE_PATH`. Basic weather-provider access works without a key.
- `npm run doctor` checks `/health` and `/api/locations` on a running server. It defaults to `http://127.0.0.1:3000`; for Portless, set `WEATHER_STARTER_URL` to the printed URL. PowerShell example: `$env:WEATHER_STARTER_URL = 'http://weather-starter.localhost:1355'`.
- `npm run lint` checks the React frontend, TypeScript backend, tests, and project scripts using the root `eslint.config.js`. Prettier handles formatting separately through `npm run format`.
- The README's feature-task list includes implemented features and some older endpoint descriptions. Check source and tests before treating those entries as outstanding work or current API contracts.
