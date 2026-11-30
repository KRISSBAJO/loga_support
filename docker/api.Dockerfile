FROM node:22-slim
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @logaxp/api...
COPY packages/db packages/db
COPY apps/api apps/api
RUN chmod a+r package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json && chmod -R a+rX packages/db apps/api
ENV NODE_ENV=production API_HOST=0.0.0.0
USER node
WORKDIR /app/apps/api
CMD ["node_modules/.bin/tsx", "src/main.ts"]
