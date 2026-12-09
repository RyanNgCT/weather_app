# Database changes

Read when changing persistence, schema, migrations, or local database state.

- `backend/src/db.ts` owns the SQLite connection and persistence helpers. `backend/src/schema.ts` defines Drizzle tables and `WeatherSnapshot`.
- `drizzle.config.ts` points to the schema and database; `backend/drizzle/` stores SQL migrations and metadata.
- After a stored schema change, run `npm run db:generate` and include the generated migration and metadata with the source changes. Update the mappings/defaults described in [TypeScript guidance](typescript.md).
- `npm run db:migrate` applies migrations to the configured database. Backend database initialization also applies migrations automatically.
- Validate migrations against an isolated database using `DATABASE_PATH`, rather than the existing user database. See [test setup](testing.md#backend-test-patterns) for import-order requirements.
- `backend/weather.db` and its WAL/SHM files contain local user data. `npm run reset` removes the local database; use it only when a reset is requested or explicitly authorized.
