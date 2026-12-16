# One image for the API, the worker and the one-off migration task. Build from the repository root:
#   docker build -f infra/aws/api.Dockerfile -t erp-api .
FROM node:24.24.0-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.34.9
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @erp/api... \
 && pnpm --filter @erp/contracts build \
 && pnpm --filter @erp/api exec prisma generate \
 && pnpm --filter @erp/api build

FROM node:24.24.0-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /repo
COPY --from=build --chown=node:node /repo /repo
USER node
WORKDIR /repo/apps/api
EXPOSE 4000
CMD ["node", "dist/main.js"]
