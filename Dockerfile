# syntax=docker/dockerfile:1.7
#
# Production images for RoamTwice. One build stage compiles the whole workspace once; each runtime
# target copies only what its process needs and runs as the unprivileged `node` user (uid 1000).
#
#   docker build --target api     -t roamtwice-api .
#   docker build --target worker  -t roamtwice-worker .
#   docker build --target web     -t roamtwice-web --build-arg API_INTERNAL_URL=http://api:4000 .
#   docker build --target migrate -t roamtwice-migrate .
#
# The optimizer has its own image: services/optimizer/Dockerfile.

ARG NODE_IMAGE=node:24.13.1-bookworm-slim

# ───────────────────────────────────────────── base
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    TURBO_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@12.16.1 --activate
WORKDIR /repo

# ───────────────────────────────────────────── build (full workspace, dev dependencies)
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile
# The web rewrite target is resolved at build time (Next.js bakes rewrites into the routes manifest).
ARG API_INTERNAL_URL=http://api:4000
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
RUN pnpm db:generate && pnpm turbo run build --filter=@roamtwice/api --filter=@roamtwice/worker --filter=@roamtwice/web

# ───────────────────────────────────────────── production dependencies per service
# Workspace code is bundled into dist/ by tsup; only third-party packages are resolved at runtime.
# The lockfile auto-installs optional peers (Next.js for Better Auth, the Prisma CLI and its dev
# tooling for @prisma/client, Playwright for Next). Neither service imports them, so they are pruned;
# scripts/smoke-images.sh proves the pruned images still start and serve.
FROM base AS manifests
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
COPY packages/fixtures/package.json packages/fixtures/
COPY packages/simulation/package.json packages/simulation/
COPY packages/story/package.json packages/story/

FROM manifests AS api-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @roamtwice/api && \
    rm -rf node_modules/.pnpm/next@* node_modules/.pnpm/@next+* node_modules/.pnpm/playwright* \
      node_modules/.pnpm/@playwright+* node_modules/.pnpm/prisma@* node_modules/.pnpm/@prisma+studio-core@* \
      node_modules/.pnpm/@prisma+dev@* node_modules/.pnpm/@prisma+engines@* node_modules/.pnpm/@electric-sql+* \
      node_modules/.pnpm/effect@* node_modules/.pnpm/@img+* node_modules/.pnpm/sharp@* node_modules/.pnpm/typescript@*

FROM manifests AS worker-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @roamtwice/worker && \
    rm -rf node_modules/.pnpm/next@* node_modules/.pnpm/@next+* node_modules/.pnpm/playwright* \
      node_modules/.pnpm/@playwright+* node_modules/.pnpm/prisma@* node_modules/.pnpm/@prisma+studio-core@* \
      node_modules/.pnpm/@prisma+dev@* node_modules/.pnpm/@prisma+engines@* node_modules/.pnpm/@electric-sql+* \
      node_modules/.pnpm/effect@* node_modules/.pnpm/@img+* node_modules/.pnpm/sharp@* node_modules/.pnpm/typescript@*

# ───────────────────────────────────────────── api
FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production API_PORT=4000
WORKDIR /app
COPY --from=api-deps --chown=root:root /repo/node_modules ./node_modules
COPY --from=api-deps --chown=root:root /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build --chown=root:root /repo/apps/api/dist ./apps/api/dist
COPY --from=build --chown=root:root /repo/apps/api/package.json ./apps/api/package.json
USER node
WORKDIR /app/apps/api
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/api/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
STOPSIGNAL SIGTERM
CMD ["node", "--enable-source-maps", "dist/index.js"]

# ───────────────────────────────────────────── worker (stress runs, purges, video rendering)
FROM ${NODE_IMAGE} AS worker
ENV NODE_ENV=production WORKER_HEALTH_PORT=4100 RENDER_MAX_CONCURRENCY=1
WORKDIR /app
COPY --from=worker-deps --chown=root:root /repo/node_modules ./node_modules
COPY --from=worker-deps --chown=root:root /repo/apps/worker/node_modules ./apps/worker/node_modules
COPY --from=build --chown=root:root /repo/apps/worker/dist ./apps/worker/dist
COPY --from=build --chown=root:root /repo/apps/worker/assets ./apps/worker/assets
COPY --from=build --chown=root:root /repo/apps/worker/package.json ./apps/worker/package.json
USER node
WORKDIR /app/apps/worker
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.WORKER_HEALTH_PORT||4100)+'/healthz/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
STOPSIGNAL SIGTERM
CMD ["node", "--enable-source-maps", "dist/index.js"]

# ───────────────────────────────────────────── web (Next.js standalone server)
FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build --chown=root:root /repo/apps/web/.next/standalone ./
COPY --from=build --chown=root:root /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=root:root /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
STOPSIGNAL SIGTERM
CMD ["node", "apps/web/server.js"]

# ───────────────────────────────────────────── migrate (one-off release task)
# Creates/updates the least-privilege application role from DATABASE_URL (idempotent, also rotates its
# password), then applies pending migrations as the owner role from MIGRATION_DATABASE_URL.
FROM build AS migrate
WORKDIR /repo/packages/db
USER node
CMD ["sh", "-c", "node_modules/.bin/tsx prisma/bootstrap-roles.ts && node_modules/.bin/prisma migrate deploy"]
