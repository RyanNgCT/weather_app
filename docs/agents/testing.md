# Testing and validation

Read when validating a change or editing tests.

## Checks by change

- Code changes: run the root `npm run build` and any backend tests relevant to the change.
- Provider, persistence, or API changes: run the full backend suite with `npm test`.
- Documentation-only changes: no application build or test run is required; check Markdown links and the diff for whitespace errors.
- Focused provider tests: `npx vitest run backend/src/weather.test.ts`.
- Focused route tests: `npx vitest run backend/src/routes/locations.test.ts`.

## Backend test patterns

- Tests live beside backend code as `*.test.ts`. `vitest.config.ts` selects backend tests, uses the Node environment, and disables file parallelism.
- Route tests inject a weather client into `createApp`, disable frontend serving and request logging, and use a temporary database.
- Set `DATABASE_PATH` before importing modules that initialize `db.ts`; close the database before cleaning up temporary files.
- Mock provider fetches in weather tests so tests do not depend on live API availability or rate limits.

## UI changes

There is currently no frontend test suite. In the running app, verify the affected location workflows, mobile layouts, theme appearance, and keyboard interaction. Shared UI changes need checks across the available themes.
