const fs = require('fs');
const path = require('path');

const frontendDir = path.resolve(__dirname, '..');
const repoDir = path.resolve(frontendDir, '..');

const dockerfile = fs.readFileSync(path.join(frontendDir, 'Dockerfile'), 'utf8');
const dockerignore = fs.readFileSync(path.join(frontendDir, '.dockerignore'), 'utf8');
const compose = fs.readFileSync(path.join(repoDir, 'docker-compose.yaml'), 'utf8');

describe('frontend Dockerfile', () => {
    it('removes private registry prefix and node:16 base image', () => {
        expect(dockerfile).not.toContain('registry.jahiduls.mint');
        expect(dockerfile).not.toMatch(/node:16\b/);
    });

    it('uses multi-stage docker.io/library/node:22-alpine with pnpm@7 production install', () => {
        expect(dockerfile).toContain('FROM docker.io/library/node:22-alpine AS deps');
        expect(dockerfile).toMatch(/\nFROM docker\.io\/library\/node:22-alpine\n/);
        expect(dockerfile).toContain('RUN npm install -g pnpm@7');
        expect(dockerfile).toContain('COPY package.json pnpm-lock.yaml ./');
        expect(dockerfile).not.toContain('src/package.json');
        expect(dockerfile).toContain('RUN pnpm install --prod --frozen-lockfile');
    });

    it('runs in production mode as non-root node user on port 3000', () => {
        expect(dockerfile).toContain('ENV NODE_ENV=production');
        expect(dockerfile).toContain('COPY --from=deps --chown=node:node /app/node_modules ./node_modules');
        expect(dockerfile).toContain('COPY --chown=node:node package.json ./');
        expect(dockerfile).toContain('COPY --chown=node:node bin ./bin');
        expect(dockerfile).toContain('COPY --chown=node:node src ./src');
        expect(dockerfile).toMatch(/^USER node$/m);
        expect(dockerfile).toMatch(/^EXPOSE 3000$/m);
        expect(dockerfile).toContain('CMD ["node", "bin/start-server.js"]');
    });
});

describe('frontend .dockerignore', () => {
    it('excludes node_modules and __tests__', () => {
        const lines = dockerignore.split(/\r?\n/).map((line) => line.trim());
        expect(lines).toContain('node_modules');
        expect(lines).toContain('__tests__');
    });
});

describe('docker-compose.yaml', () => {
    it('removes private registry prefixes from service images', () => {
        expect(compose).not.toContain('registry.jahiduls.mint/');
    });

    it('configures videos-app on unprivileged port 3000', () => {
        expect(compose).toContain('- PORT=3000');
        expect(compose).toMatch(/expose:\s*\r?\n\s*-\s*3000\b/);
        expect(compose).toContain('- traefik.http.services.videos.loadbalancer.server.port=3000');
    });
});
