jest.mock('camelcase-keys', () => {
    const toCamel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const convert = (val) => {
        if (Array.isArray(val)) return val.map(convert);
        if (val && typeof val === 'object') {
            return Object.fromEntries(Object.entries(val).map(([k, v]) => [toCamel(k), v]));
        }
        return val;
    };
    return convert;
});

const express = require('express');
const supertest = require('supertest');

const createExpressApp = require('../src/express');
const createPingApp = require('../src/apps/ping');
const createHomeApp = require('../src/apps/home');
const createRecordViewingsApp = require('../src/apps/record-viewings');
const mustBeLoggedIn = require('../src/express/must-be-logged-in');
const mustBeAdminUser = require('../src/express/must-be-admin-user');
const lastResortErrorHandler = require('../src/express/last-resort-error-handler');

const testEnv = { appName: 'Videos App Test', env: 'test' };
const noOpRouter = express.Router();

const buildMockDb = (pagesRows, videosRows) => {
    const client = (table) => {
        if (table === 'pages') {
            return { where: () => ({ limit: () => Promise.resolve(pagesRows) }) };
        }
        if (table === 'creators_portal_videos') {
            return { select: () => Promise.resolve(videosRows) };
        }
        return Promise.resolve([]);
    };
    return Promise.resolve(client);
};

describe('express middleware and routes', () => {
    it('mustBeLoggedIn redirects unauthenticated requests and allows authenticated ones', () => {
        const next = jest.fn();
        const res = { redirect: jest.fn() };
        mustBeLoggedIn({ session: {} }, res, next);
        expect(res.redirect).toHaveBeenCalledWith('/auth/log-in');
        expect(next).not.toHaveBeenCalled();

        mustBeLoggedIn({ session: { userId: 'u-1' } }, res, next);
        expect(next).toHaveBeenCalledTimes(1);
    });

    it('mustBeAdminUser redirects non-admins and allows admins', () => {
        const next = jest.fn();
        const res = { redirect: jest.fn() };
        mustBeAdminUser({ session: { role: ['user'] } }, res, next);
        expect(res.redirect).toHaveBeenCalledWith('/');
        expect(next).not.toHaveBeenCalled();

        mustBeAdminUser({ session: { role: ['admin'] } }, res, next);
        expect(next).toHaveBeenCalledTimes(1);
    });

    it('lastResortErrorHandler returns 500 error', () => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
        lastResortErrorHandler(new Error('boom'), { context: { traceId: 't-1' } }, res, () => {});
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.send).toHaveBeenCalledWith('error');
        spy.mockRestore();
    });

    it('GET / renders home page with videos from db', async () => {
        const db = buildMockDb(
            [{ page_name: 'home', page_data: { videosWatched: 5 } }],
            [{ id: 'v1', name: 'Intro', description: 'First video', views: 5 }]
        );
        const app = createExpressApp({
            config: {
                homeApp: createHomeApp({ db }),
                pingApp: createPingApp({ env: testEnv }),
                recordViewingsApp: noOpRouter,
                registerUsersApp: noOpRouter,
                authenticationApp: noOpRouter,
                creatorsPortalApp: noOpRouter,
                adminApp: noOpRouter,
                manageUsersApp: noOpRouter,
            },
            env: testEnv,
        });

        const res = await supertest(app).get('/').expect(200);
        expect(res.text).toContain('Intro');
    });

    it('POST /record-viewings/:videoId writes VideoViewed event and redirects', async () => {
        const messageStore = { write: jest.fn().mockResolvedValue({}) };
        const app = express();
        app.use((req, _res, next) => {
            req.context = { traceId: 'trace-1', userId: 'user-1' };
            next();
        });
        app.use('/record-viewings', createRecordViewingsApp({ messageStore }));

        await supertest(app).post('/record-viewings/vid-42').expect(302).expect('Location', '/');
        expect(messageStore.write).toHaveBeenCalledWith(
            'viewing-vid-42',
            expect.objectContaining({
                type: 'VideoViewed',
                data: { userId: 'user-1', videoId: 'vid-42' },
                metadata: { traceId: 'trace-1', userId: 'user-1' },
            })
        );
    });
});
