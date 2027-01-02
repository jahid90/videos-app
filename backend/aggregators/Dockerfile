FROM docker.io/library/node:22-alpine AS deps

RUN npm install -g pnpm@7

WORKDIR /aggregators
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM docker.io/library/node:22-alpine

ENV NODE_ENV=production

WORKDIR /aggregators
COPY --from=deps --chown=node:node /aggregators/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node bin ./bin
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node src ./src

USER node

CMD ["node", "bin/start-server.js"]
