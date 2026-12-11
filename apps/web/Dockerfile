# SPDX-License-Identifier: AGPL-3.0-or-later
FROM node:24-slim AS build
WORKDIR /repo
RUN corepack enable
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/ui/package.json packages/ui/
COPY packages/i18n/package.json packages/i18n/
RUN pnpm install --frozen-lockfile --filter @swar/web...
COPY packages/ui packages/ui
COPY packages/i18n packages/i18n
COPY apps/web apps/web
RUN pnpm --filter @swar/web build

FROM node:24-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/forwarded.cjs ./apps/web/forwarded.cjs
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# forwarded.cjs appends each connection's address to X-Forwarded-For (see the file).
CMD ["node", "--require", "./apps/web/forwarded.cjs", "apps/web/server.js"]
