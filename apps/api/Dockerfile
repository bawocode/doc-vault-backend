# DocVault API and Node workers (ROLE=api | worker | migrate), one image. Built from the repository root:
#   docker build -f apps/api/Dockerfile -t docvault-api .
# Works on x86 and ARM (the free test server is ARM).
FROM node:24-bookworm-slim AS build
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY apps/api/package.json apps/api/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile --filter @docvault/api...
COPY packages/contracts packages/contracts
COPY apps/api apps/api
RUN pnpm --filter @docvault/api build \
 && pnpm --filter @docvault/api deploy --prod --legacy /out \
 && cp -r apps/api/dist apps/api/migrations /out/

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
EXPOSE 3000
# Exec form: Node is PID 1 and receives SIGTERM (graceful shutdown drains requests and workers).
CMD ["node", "dist/main.js"]
