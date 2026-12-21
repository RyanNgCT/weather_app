# syntax=docker/dockerfile:1

# Build stage: install all workspace dependencies and build the app and documentation.
FROM node:24-slim AS build

WORKDIR /app

# Copy workspace manifests first so dependency installation is cached independently of source changes.
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN HUSKY=0 npm ci

COPY . .

# No production migrations or secrets are used during the image build.
RUN npm run build && npm run docs:build

# Runtime stage: production dependencies and built outputs only, running as the non-root node user.
FROM node:24-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

# Install only root and backend runtime dependencies. --ignore-scripts skips the root
# `prepare: husky` hook that cannot run once devDependencies are omitted; none of the
# production runtime dependencies require lifecycle scripts. The workspace filter keeps
# frontend-only production packages (React, Leaflet, fonts) and the frontend workspace
# out of the runtime image.
RUN npm ci --omit=dev --ignore-scripts --workspace backend --include-workspace-root \
    && npm cache clean --force

# Layout matches Express path resolution from /app/backend/dist:
# frontend/dist -> /app/frontend/dist, docs/dist -> /app/docs/dist,
# and migrations are read from /app/backend/drizzle.
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/drizzle ./backend/drizzle
COPY --from=build /app/frontend/dist ./frontend/dist
COPY --from=build /app/docs/dist ./docs/dist

USER node

EXPOSE 3000

CMD ["node", "--disable-warning=ExperimentalWarning", "backend/dist/server.js"]
