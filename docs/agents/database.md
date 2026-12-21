# Database changes

Read when changing persistence, schema, migrations, or local database state.

- `backend/src/db.ts` owns the SQLite connection and persistence helpers. `backend/src/schema.ts` defines Drizzle tables and `WeatherSnapshot`.
- `drizzle.config.ts` points to the schema and database; `backend/drizzle/` stores SQL migrations and metadata.
- After a stored schema change, run `npm run db:generate` and include the generated migration and metadata with the source changes. Update the mappings/defaults described in [TypeScript guidance](typescript.md).
- Backend database initialization applies migrations automatically through `node:sqlite`.
  `npm run db:migrate` is the Drizzle CLI alternative for the configured database, but it currently
  requires installing `better-sqlite3` or `@libsql/client` first; neither is a project dependency.
- Validate migrations against an isolated database using `DATABASE_PATH`, rather than the existing user database. See [test setup](testing.md#backend-test-patterns) for import-order requirements.
- `backend/weather.db` and its WAL/SHM files contain local user data. `npm run reset` removes the local database; use it only when a reset is requested or explicitly authorized.
