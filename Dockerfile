# One image for both `web` and `worker` (and the one-shot `migrate` step).
# Same code, same build; docker-compose only changes the command that runs.
# Multi-stage: the heavy build tools stay in the build stages, and only the
# small result is copied into the final image.

# ---- Stage 1: install dependencies (cached unless package*.json changes) ----
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---- Stage 2: build the website and bundle the worker ----
FROM deps AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
# `next build` -> .next/standalone (website + only the node_modules it needs)
# `build:worker` -> dist/worker.mjs and dist/migrate.mjs (single-file bundles)
RUN npm run build && npm run build:worker

# ---- Stage 3: the image people actually run ----
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    MIGRATIONS_DIR=/app/drizzle

# The website: server.js plus its traced node_modules, then its static assets.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
# The worker + migrate bundles, and the SQL migration files.
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle

# Do not run as root inside the container (the `node` user ships with the base image).
USER node
EXPOSE 3000

# Default command = the website. docker-compose overrides it for worker and migrate.
CMD ["node", "server.js"]
