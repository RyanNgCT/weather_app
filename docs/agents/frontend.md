# Frontend and themes

Read when changing React behavior, dashboard components, styling, or the map.

## State and requests

- `frontend/src/api.ts` owns HTTP helpers; keep API requests relative to `/api` because Express serves both API and frontend from the same origin. The browser sends the HttpOnly visitor session cookie automatically; do not add client-side session token storage or cross-origin API URLs.
- `frontend/src/state/store.tsx` owns locations, selection, pending actions, and errors. Route location actions through the store and HTTP helpers. The first `/api/locations` request resolves the visitor session; creation and area creation must wait for that initial load (`ensureInitialLoad`) so an add cannot race into a different session.
- Use the existing `logInteraction` helper for frontend action events.
- Dashboard components live in `frontend/src/components/`. The map displays saved locations and supports expansion; adding locations belongs in the existing form flow.
- `Layout.tsx` renders the header **Docs** anchor targeting `/docs/` beside `ThemeSelector`. Keep it a normal anchor with visible keyboard focus and check narrow/mobile header layout across themes. The built docs include a **Back to app** link to `/`.

## Themes

- `frontend/src/state/theme.tsx` owns theme selection and persistence.
- Apple styling lives in `frontend/src/index.css` and component styles. Additional themes live in `frontend/src/themes/` and are scoped with `:root[data-theme='...']`.
- Register new themes in `state/theme.tsx` and import their styles/fonts in `frontend/src/main.tsx`.
- Reuse existing CSS variables and `weather-*` hooks. Keep theme-specific overrides inside their theme selector. The Docs link uses the shared `weather-docs-link` styling hooks.
- Follow the [UI validation checklist](testing.md#ui-and-deployment-validation) after shared component or styling changes.
