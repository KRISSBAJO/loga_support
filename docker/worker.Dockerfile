# The background worker: scans uploads, sends email, delivers webhooks, builds exports.
# Build from the repository root:  docker build -f docker/worker.Dockerfile -t logaxp-worker .
# Everything it needs to know comes from environment variables (see .env.example);
# no .env file and no secret is copied into the image.
FROM node:22-slim
RUN corepack enable
WORKDIR /app

# Dependencies first, so a change to the code does not download them again.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/db/package.json packages/db/
COPY apps/worker/package.json apps/worker/
RUN pnpm install --frozen-lockfile --filter @logaxp/worker...

COPY --chown=node:node packages/db packages/db
COPY --chown=node:node apps/worker apps/worker

RUN chmod a+r package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json && chmod -R a+rX packages/db apps/worker && test -f packages/db/src/migrate.ts
ENV NODE_ENV=production
USER node
WORKDIR /app/apps/worker
CMD ["node_modules/.bin/tsx", "src/main.ts"]
