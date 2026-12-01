FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @logaxp/web
COPY apps/web apps/web
# The docs at /docs show the agent API contract as it is written.
COPY docs/api docs/api
RUN pnpm --filter @logaxp/web build && chmod -R a+rX apps/web/dist


FROM node:22-slim AS homepage
WORKDIR /landing
ARG VITE_HELP_CENTER_URL=https://logaxp.help-staging.logaxp.com
COPY landing/package.json landing/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY landing/ ./
RUN npm run build -- --base=/homepage/ && chmod -R a+rX dist


FROM nginxinc/nginx-unprivileged:stable-alpine
COPY --from=build /app/apps/web/dist/ /usr/share/nginx/html/
COPY --from=homepage /landing/dist/ /usr/share/nginx/html/homepage/
COPY --chmod=0444 docker/web.conf.template /opt/web.conf.template
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT []
CMD ["sh","-ec","envsubst '$PORT $API_HOST' < /opt/web.conf.template > /tmp/web.conf && exec nginx -c /tmp/web.conf -g 'daemon off;'"]
