FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @logaxp/web
COPY apps/web apps/web
RUN pnpm --filter @logaxp/web build

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY --from=build /app/apps/web/dist/ /usr/share/nginx/html/
COPY docker/web.conf.template /etc/nginx/templates/default.conf.template
ENV PORT=8080
EXPOSE 8080
