# TypeScript conventions

Read when editing TypeScript or changing data contracts.

- Most TS/TSX files use two spaces, single quotes, and semicolons; match the surrounding file.
- Backend ESM uses NodeNext resolution: local TypeScript imports use `.js` suffixes. Frontend uses bundler resolution and extensionless imports.
- Database properties use camelCase internally; serialized weather fields use snake_case.
- When changing a weather field, update `backend/src/schema.ts`, the mappings/defaults in `backend/src/db.ts`, affected route responses, and `frontend/src/types.ts` and consumers together. Follow [database guidance](database.md) for stored schema changes.
