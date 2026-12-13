# One image: Express serves the API under /api and the static Next.js export.
# See docs/deployment.md.

FROM node:22-slim AS build
RUN npm install -g pnpm@12.23.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @app/web build \
 && pnpm --filter @app/api build \
 && pnpm --filter @app/api deploy --prod --legacy /deploy

FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build --chown=node:node /deploy/node_modules ./node_modules
COPY --from=build --chown=node:node /deploy/package.json ./package.json
COPY --from=build --chown=node:node /repo/apps/api/dist ./dist
COPY --from=build --chown=node:node /repo/apps/web/out ./public
USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]
