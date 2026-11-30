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
COPY --chmod=0444 docker/web.conf.template /opt/web.conf.template
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT []
CMD ["sh","-ec","envsubst '$PORT $API_HOST' < /opt/web.conf.template > /tmp/web.conf && exec nginx -c /tmp/web.conf -g 'daemon off;'"]
