FROM docker.io/library/node:26-alpine AS deps

RUN npm install -g pnpm@7

WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM docker.io/library/node:26-alpine

ENV NODE_ENV=production

WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node bin ./bin
COPY --chown=node:node src ./src

USER node

EXPOSE 3000

CMD ["node", "bin/start-server.js"]
