# Testing and validation

Read when validating a change or editing tests.

## Checks by change

- Code changes: run the root `npm run build` and any backend tests relevant to the change.
- Provider, persistence, session, or API changes: run the full backend suite with `npm test`.
- Documentation/CI changes: run `npm run docs:build`, `npx prettier --check` on changed Markdown/config files, and `git diff --check`. CI also runs `npm run docs:build` across the OS matrix.
- Focused provider tests: `npx vitest run backend/src/weather.test.ts`.
- Focused route tests: `npx vitest run backend/src/routes/locations.test.ts`.
- Focused session tests: `npx vitest run backend/src/visitors.test.ts`.
- Focused migration/claim tests: `npx vitest run backend/src/migrate.test.ts backend/src/claimLegacy.test.ts backend/src/schemaVerification.test.ts`.

## Backend test patterns

- Tests live beside backend code as `*.test.ts`. `vitest.config.ts` selects backend tests, uses the Node environment, disables file parallelism, and sets `NODE_ENV=test` with silent logs. Tests must fail fast if hosted Turso credentials are present in the environment.
- Relevant suites: `server.test.ts` (health, frontend logs), `routes/locations.test.ts` (CRUD, bounds, per-visitor duplicates, refresh failures, isolation), `weather.test.ts` (feeds, matching, caching, retries), `dbConfig.test.ts` and `dbAdapter.test.ts` (adapter selection and behavior), `migrations.test.ts` (empty and pre-change databases), `visitors.test.ts` (cookies, sliding expiry, same-origin checks, ownership guards), `logger.test.ts` (header redaction and log destinations), `docsRouting.test.ts` (`/docs` redirect, static assets, docs 404 isolation), `migrate.test.ts`, `schemaVerification.test.ts`, `claimLegacy.test.ts`, `shutdown.test.ts`, and `startScript.test.ts`.
- Route/session tests inject a weather client into `createApp`, disable frontend serving and request logging, and use a temporary database. Use separate cookie-preserving Supertest clients when checking visitor isolation.
- Set `DATABASE_PATH` before importing modules that initialize `db.ts`; close the database before cleaning up temporary files. Never point tests at `backend/weather.db` or a hosted database. Turso adapter tests use injected fake clients.
- Mock provider fetches in weather tests so tests do not depend on live API availability or rate limits.

## UI and deployment validation

There is currently no frontend test suite. In the running app, verify the affected location workflows, mobile layouts, theme appearance, and keyboard interaction. Shared UI changes need checks across the available themes and both `Docs` link focus and header layout beside the theme selector.

Container/Docker checks and protected Vercel preview checks require Docker or owner cloud-account access and are not part of the automated unit suite. Do not claim they ran if the tools or credentials were unavailable. When they are available, follow the protected-preview checklist in the [deployment guide](../src/content/docs/deployment.md): two browser profiles, authorization isolation, duplicate Bishan per visitor, hosted persistence across redeploys/cold starts, cookie clearing, docs navigation/assets/search, regression workflows, and keyboard/mobile/themes.
