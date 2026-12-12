# syntax=docker/dockerfile:1
FROM node:20-slim AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/landing/package.json apps/landing/
COPY apps/server/package.json apps/server/
COPY apps/ui/package.json apps/ui/
COPY apps/desktop/package.json apps/desktop/
COPY apps/vscode-ext/package.json apps/vscode-ext/
RUN pnpm install --frozen-lockfile --filter @cch/landing
COPY apps/landing apps/landing
RUN pnpm --filter @cch/landing build

FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
COPY --from=build /repo/apps/landing/dist /usr/share/nginx/html
EXPOSE 8080
