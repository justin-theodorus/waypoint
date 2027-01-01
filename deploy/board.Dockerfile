# The built board in the proxy that serves it. Mount deploy/Caddyfile as /etc/caddy/Caddyfile.
FROM node:22-trixie-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
# Corepack takes the version of pnpm from here.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY core/typescript/package.json core/typescript/
COPY board/package.json board/
# On its own, so that a change to the code does not install every dependency again.
RUN corepack enable && pnpm install --frozen-lockfile --filter @waypoint/board...
COPY tsconfig.base.json ./
COPY core/typescript core/typescript
COPY board board
RUN pnpm --filter @waypoint/board build

FROM caddy:2.11-alpine
COPY --from=build /app/board/dist /srv
