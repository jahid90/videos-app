const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const componentsDir = path.resolve(__dirname, '..');
const dockerfile = fs.readFileSync(path.join(componentsDir, 'Dockerfile'), 'utf8');
const dockerignore = fs.readFileSync(path.join(componentsDir, '.dockerignore'), 'utf8');

describe('components Dockerfile', () => {
    it('removes private registry prefix and node:16 base image', () => {
        assert.ok(!dockerfile.includes('registry.jahiduls.mint'));
        assert.doesNotMatch(dockerfile, /node:16\b/);
    });

    it('uses multi-stage docker.io/library/node:22-alpine with pnpm@7 production install', () => {
        assert.ok(dockerfile.includes('FROM docker.io/library/node:22-alpine AS deps'));
        assert.match(dockerfile, /\nFROM docker\.io\/library\/node:22-alpine\n/);
        assert.ok(dockerfile.includes('RUN npm install -g pnpm@7'));
        assert.ok(dockerfile.includes('COPY package.json pnpm-lock.yaml ./'));
        assert.ok(dockerfile.includes('RUN pnpm install --prod --frozen-lockfile'));
    });

    it('creates node-owned /tmp/emails and runs in production mode as non-root node user', () => {
        assert.ok(dockerfile.includes('ENV NODE_ENV=production'));
        assert.ok(dockerfile.includes('RUN mkdir -p /tmp/emails && chown node:node /tmp/emails'));
        assert.ok(
            dockerfile.includes(
                'COPY --from=deps --chown=node:node /components/node_modules ./node_modules'
            )
        );
        assert.ok(dockerfile.includes('COPY --chown=node:node package.json ./'));
        assert.ok(dockerfile.includes('COPY --chown=node:node bin ./bin'));
        assert.ok(dockerfile.includes('COPY --chown=node:node src ./src'));
        assert.match(dockerfile, /^USER node$/m);
        assert.ok(dockerfile.includes('CMD ["node", "bin/start-server.js"]'));
    });
});

describe('components .dockerignore', () => {
    it('excludes node_modules and __tests__', () => {
        const lines = dockerignore.split(/\r?\n/).map((line) => line.trim());
        assert.ok(lines.includes('node_modules'));
        assert.ok(lines.includes('__tests__'));
    });
});
