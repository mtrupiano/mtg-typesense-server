# Build stage: install production dependencies exactly as pinned in
# pnpm-lock.yaml. Keep the pnpm version in step with "packageManager" in
# package.json. node-linker=hoisted gives a flat node_modules (no symlinks).
FROM node:26-alpine AS deps
WORKDIR /app
RUN npm install -g pnpm@10.23.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --config.node-linker=hoisted

# Runtime stage: same base, but with npm/npx/corepack removed. The npm CLI
# bundles its own dependencies (e.g. tar) that carry CVEs and are never used
# by the app at runtime.
FROM node:26-alpine
ENV NODE_ENV=production

# apk upgrade picks up Alpine security fixes released since the base image
# was built (CI's Trivy scan fails the build on fixable HIGH/CRITICAL CVEs)
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && mkdir -p /app && chown node:node /app
WORKDIR /app

COPY --chown=node:node --from=deps /app/node_modules ./node_modules
COPY --chown=node:node . .

USER node

EXPOSE 3000
# The server has under 1 GB of memory, shared with Typesense. Cards are imported
# in small batches, so a small heap is enough.
CMD ["node", "--max-old-space-size=256", "/app/index.js"]
