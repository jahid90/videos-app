FROM docker.io/library/node:22-alpine AS deps

RUN npm install -g pnpm@7

WORKDIR /components
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM docker.io/library/node:22-alpine

ENV NODE_ENV=production

RUN mkdir -p /tmp/emails && chown node:node /tmp/emails

WORKDIR /components
COPY --from=deps --chown=node:node /components/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node bin ./bin
COPY --chown=node:node src ./src

USER node

CMD ["node", "bin/start-server.js"]
