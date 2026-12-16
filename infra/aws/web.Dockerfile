# docker build -f infra/aws/web.Dockerfile --build-arg API_INTERNAL_URL=http://api.erp.internal:4000 -t erp-web .
FROM node:24.24.0-bookworm-slim AS build
RUN npm install -g pnpm@10.34.9
# Next.js fixes rewrite destinations at build time.
ARG API_INTERNAL_URL
ENV API_INTERNAL_URL=$API_INTERNAL_URL NEXT_TELEMETRY_DISABLED=1
WORKDIR /repo
COPY . .
RUN test -n "$API_INTERNAL_URL" \
 && pnpm install --frozen-lockfile --filter @erp/web... \
 && pnpm --filter @erp/contracts build \
 && pnpm --filter @erp/web build

FROM node:24.24.0-bookworm-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /repo
COPY --from=build --chown=node:node /repo /repo
USER node
WORKDIR /repo/apps/web
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
