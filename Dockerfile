# Build stage: npm is only needed to install dependencies
FROM node:26-alpine AS deps
WORKDIR /app
COPY ./package*.json ./
RUN npm i --omit=dev && npm cache clean --force

# Runtime stage: same base, but with npm/npx/corepack removed. The npm CLI
# bundles its own dependencies (e.g. tar) that carry CVEs and are never used
# by the app at runtime.
FROM node:26-alpine
ENV NODE_ENV=production

RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    # The scrape writes cards.json into /app, so the non-root user must own it
    && mkdir -p /app && chown node:node /app
WORKDIR /app

COPY --chown=node:node --from=deps /app/node_modules ./node_modules
COPY --chown=node:node . .

USER node

EXPOSE 3000
CMD ["node", "--max-old-space-size=4076", "/app/index.js"]
