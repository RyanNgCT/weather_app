# Frontend and themes

Read when changing React behavior, dashboard components, styling, or the map.

## State and requests

- `frontend/src/api.ts` owns HTTP helpers; keep API requests relative to `/api` because Express serves both API and frontend.
- `frontend/src/state/store.tsx` owns locations, selection, pending actions, and errors. Route location actions through the store and HTTP helpers.
- Use the existing `logInteraction` helper for frontend action events.
- Dashboard components live in `frontend/src/components/`. The map displays saved locations and supports expansion; adding locations belongs in the existing form flow.

## Themes

- `frontend/src/state/theme.tsx` owns theme selection and persistence.
- Apple styling lives in `frontend/src/index.css` and component styles. Additional themes live in `frontend/src/themes/` and are scoped with `:root[data-theme='...']`.
- Register new themes in `state/theme.tsx` and import their styles/fonts in `frontend/src/main.tsx`.
- Reuse existing CSS variables and `weather-*` hooks. Keep theme-specific overrides inside their theme selector.
- Follow the [UI validation checklist](testing.md#ui-changes) after shared component or styling changes.
