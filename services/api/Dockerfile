# SPDX-License-Identifier: AGPL-3.0-or-later
FROM node:24-slim AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY services/api/package.json services/api/
COPY packages/api-schema/package.json packages/api-schema/
RUN pnpm install --frozen-lockfile --filter @swar/api...
COPY services/api services/api
RUN pnpm --filter @swar/api build && pnpm --filter @swar/api deploy --legacy --prod /out

FROM node:24-slim
ENV NODE_ENV=production SWAR_PROTO_DIR=/app/proto SWAR_MIGRATIONS_DIR=/app/drizzle
WORKDIR /app
COPY --from=build /out .
COPY proto /app/proto
COPY services/api/drizzle /app/drizzle
# Resumable uploads (mount a volume shared by all replicas here).
RUN mkdir -p /uploads && chown node:node /uploads
ENV SWAR_UPLOAD_DIR=/uploads
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--import", "./dist/instrument.js", "dist/main.js"]
