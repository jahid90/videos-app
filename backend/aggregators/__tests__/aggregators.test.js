process.env.NODE_ENV = 'test';
process.env.ENABLE_DEBUG = 'false';
process.env.DATABASE_CONNECTION_STRING = 'postgres://localhost:5432/videos';
process.env.MESSAGE_STORE_CONNECTION_STRING = 'postgres://localhost:5432/message_store';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Bluebird = require('bluebird');
const knex = require('knex');
const pg = require('pg');
const uuid = require('uuid');
const createMessageStore = require('@jahid90/lib-message-store');

const env = require('../src/env');
const createConfig = require('../src/config');
const createKnexClient = require('../src/knex-client');
const createPostgresClient = require('../src/postgres-client');

const createHomePageAggregator = require('../src/pages/home-page');
const createUserCredentialsAggregator = require('../src/users/user-credentials');
const createCreatorsVideosAggregator = require('../src/videos/creators-videos');
const createVideoOperationsAggregator = require('../src/videos/video-operations');
const createAdminUsersAggregator = require('../src/admin/admin-users');
const createAdminCategoriesAggregator = require('../src/admin/admin-categories');
const createAdminEntitiesAggregator = require('../src/admin/admin-entities');
const createAdminEventTypesAggregator = require('../src/admin/admin-event-types');
const createAdminStreamsAggregator = require('../src/admin/admin-streams');
const createAdminSubscriberPositionsAggregator = require('../src/admin/admin-subscriber-positions');

const createFakeMessageStore = () => {
    const subscriptions = [];

    return {
        subscriptions,
        createSubscription: (opts) => {
            const sub = { ...opts, started: false };
            subscriptions.push(sub);
            return {
                start: () => {
                    sub.started = true;
                },
            };
        },
    };
};

const createFakeKnex = () => {
    const rawCalls = [];
    const tableCalls = [];

    const client = (table) => {
        const entry = { table, update: null, wheres: [] };
        tableCalls.push(entry);

        const builder = {
            update: (values) => {
                entry.update = values;
                return builder;
            },
            where: (...args) => {
                entry.wheres.push(args);
                return builder;
            },
            then: (resolve, reject) => Bluebird.resolve(1).then(resolve, reject),
        };

        return builder;
    };

    client.raw = (sql, bindings) => {
        rawCalls.push({ sql, bindings });
        return Bluebird.resolve(1);
    };

    return {
        db: Bluebird.resolve(client),
        rawCalls,
        tableCalls,
    };
};

describe('aggregators module and dependency smoke', () => {
    it('loads runtime modules and constructs messageStore without connecting', () => {
        assert.equal(typeof createConfig, 'function');
        assert.equal(typeof createKnexClient, 'function');
        assert.equal(typeof knex, 'function');
        assert.equal(typeof pg.Client, 'function');
        assert.equal(typeof uuid.v4, 'function');

        const postgresClient = createPostgresClient({
            connectionString: env.messageStoreConnectionString,
        });
        assert.equal(typeof postgresClient.query, 'function');
        assert.equal(typeof postgresClient.stop, 'function');

        const messageStore = createMessageStore({ driver: 'in-memory' });
        assert.equal(typeof messageStore.createSubscription, 'function');
        assert.equal(typeof messageStore.write, 'function');
        assert.equal(typeof messageStore.read, 'function');
        assert.equal(typeof messageStore.project, 'function');
    });
});

describe('home-page aggregator', () => {
    it('ensures home page on start and handles VideoViewed', async () => {
        const { db, rawCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createHomePageAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.equal(sub.streamName, 'viewing');
        assert.equal(sub.subscriberId, 'aggregators:home-page');

        agg.start();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(sub.started, true);
        assert.match(rawCalls[0].sql, /INSERT INTO\s+pages/i);
        assert.deepEqual(rawCalls[0].bindings, {
            pageData: { lastViewProcessed: 0, videosWatched: 0 },
        });

        await sub.handlers.VideoViewed({ globalPosition: 7 });
        assert.match(rawCalls[1].sql, /UPDATE\s+pages/i);
        assert.deepEqual(rawCalls[1].bindings, { globalPosition: 7 });
    });
});

describe('user-credentials aggregator', () => {
    it('handles Registered, AdminPrivilegeAdded, and AdminPrivilegeRemoved', async () => {
        const { db, rawCalls, tableCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createUserCredentialsAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.equal(sub.streamName, 'identity');
        assert.equal(sub.subscriberId, 'aggregators:user-credentials');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.Registered({
            data: { userId: 'u1', email: 'u1@example.com', passwordHash: 'hash' },
        });
        assert.match(rawCalls[0].sql, /INSERT INTO\s+user_credentials/i);
        assert.deepEqual(rawCalls[0].bindings, {
            id: 'u1',
            email: 'u1@example.com',
            passwordHash: 'hash',
        });

        await sub.handlers.AdminPrivilegeAdded({ data: { userId: 'u1' } });
        await sub.handlers.AdminPrivilegeRemoved({ data: { userId: 'u1' } });
        assert.deepEqual(tableCalls[0].update, { role: 'admin' });
        assert.deepEqual(tableCalls[0].wheres, [[{ id: 'u1' }]]);
        assert.deepEqual(tableCalls[1].update, { role: null });
        assert.deepEqual(tableCalls[1].wheres, [[{ id: 'u1' }]]);
    });
});

describe('creators-videos aggregator', () => {
    it('handles VideoPublished, VideoNamed, VideoDescribed, and VideoViewed', async () => {
        const { db, rawCalls, tableCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createCreatorsVideosAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.deepEqual(sub.streamName, ['videoPublishing', 'viewing']);
        assert.equal(sub.subscriberId, 'aggregators:creators-videos');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.VideoPublished({
            globalPosition: 1,
            data: {
                videoId: 'vid-123-abc',
                ownerId: 'u1',
                sourceUri: 'https://example.com/src',
                transcodedUri: 'https://example.com/out',
            },
        });
        assert.match(rawCalls[0].sql, /INSERT INTO\s+creators_portal_videos/i);
        assert.equal(rawCalls[0].bindings.id, 'vid-123-abc');

        await sub.handlers.VideoNamed({
            streamName: 'videoPublishing-vid-123-abc',
            globalPosition: 2,
            data: { name: 'Demo' },
        });
        assert.equal(tableCalls[0].table, 'creators_portal_videos');
        assert.deepEqual(tableCalls[0].update, { name: 'Demo', position: 2 });
        assert.deepEqual(tableCalls[0].wheres, [[{ id: 'vid-123-abc' }], ['position', '<', 2]]);

        await sub.handlers.VideoDescribed({
            streamName: 'videoPublishing-vid-123-abc',
            globalPosition: 3,
            data: { description: 'Desc' },
        });
        assert.deepEqual(tableCalls[1].update, { description: 'Desc', position: 3 });

        await sub.handlers.VideoViewed({
            streamName: 'viewing-vid-123-abc',
            globalPosition: 4,
        });
        assert.match(rawCalls[1].sql, /UPDATE\s+creators_portal_videos/i);
        assert.deepEqual(rawCalls[1].bindings, { id: 'vid-123-abc', position: 4 });
    });
});

describe('video-operations aggregator', () => {
    it('records success and rejection results', async () => {
        const { db, rawCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createVideoOperationsAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.equal(sub.streamName, 'videoPublishing');
        assert.equal(sub.subscriberId, 'components:video-operations');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.VideoNamed({
            streamName: 'videoPublishing-v1',
            metadata: { traceId: 't1' },
        });
        await sub.handlers.VideoNameRejected({
            streamName: 'videoPublishing-v1',
            metadata: { traceId: 't2' },
            data: { reason: 'empty name' },
        });
        await sub.handlers.VideoDescribed({
            streamName: 'videoPublishing-v1',
            metadata: { traceId: 't3' },
        });
        await sub.handlers.VideoDescriptionRejected({
            streamName: 'videoPublishing-v1',
            metadata: { traceId: 't4' },
            data: { reason: 'empty desc' },
        });

        assert.deepEqual(rawCalls[0].bindings, {
            traceId: 't1',
            videoId: 'v1',
            wasSuccessful: true,
            failureReason: null,
        });
        assert.deepEqual(rawCalls[1].bindings, {
            traceId: 't2',
            videoId: 'v1',
            wasSuccessful: false,
            failureReason: 'empty name',
        });
        assert.deepEqual(rawCalls[2].bindings, {
            traceId: 't3',
            videoId: 'v1',
            wasSuccessful: true,
            failureReason: null,
        });
        assert.deepEqual(rawCalls[3].bindings, {
            traceId: 't4',
            videoId: 'v1',
            wasSuccessful: false,
            failureReason: 'empty desc',
        });
    });
});

describe('admin aggregators', () => {
    it('admin-users handles identity and authentication events', async () => {
        const { db, rawCalls, tableCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createAdminUsersAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.deepEqual(sub.streamName, ['identity', 'authentication']);
        assert.equal(sub.subscriberId, 'aggregators:admin-users');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.Registered({
            globalPosition: 1,
            data: { userId: 'u1', email: 'u1@example.com' },
        });
        await sub.handlers.RegistrationEmailSent({
            globalPosition: 2,
            data: { userId: 'u1' },
        });
        await sub.handlers.AdminPrivilegeAdded({
            globalPosition: 3,
            data: { userId: 'u1' },
        });
        await sub.handlers.AdminPrivilegeRemoved({
            globalPosition: 4,
            data: { userId: 'u1' },
        });
        await sub.handlers.UserLoggedIn({
            globalPosition: 5,
            data: { userId: 'u1' },
        });

        assert.equal(rawCalls.filter((c) => /INSERT INTO\s+admin_users/i.test(c.sql)).length, 5);
        assert.equal(tableCalls[0].update.email, 'u1@example.com');
        assert.equal(tableCalls[1].update.registration_email_sent, true);
        assert.equal(tableCalls[2].update.is_admin, true);
        assert.equal(tableCalls[3].update.is_admin, false);
        assert.match(rawCalls[5].sql, /login_count = login_count \+ 1/i);
        assert.deepEqual(rawCalls[5].bindings, { id: 'u1', eventGlobalPosition: 5 });
    });

    it('admin-categories extracts category prefix including null streamName', async () => {
        const { db, rawCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createAdminCategoriesAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.equal(sub.streamName, '$all');
        assert.equal(sub.subscriberId, 'aggregators:admin-categories');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.$any({ streamName: 'identity-u1', id: 'm1', globalPosition: 1 });
        await sub.handlers.$any({ streamName: null, id: 'm2', globalPosition: 2 });

        assert.equal(rawCalls[0].bindings.categoryName, 'identity');
        assert.equal(rawCalls[1].bindings.categoryName, '');
    });

    it('admin-entities extracts hyphenated entity ID including null streamName', async () => {
        const { db, rawCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createAdminEntitiesAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.equal(sub.streamName, '$all');
        assert.equal(sub.subscriberId, 'aggregators:admin-entities');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.$any({ streamName: 'identity-u1-abc', id: 'm1', globalPosition: 1 });
        await sub.handlers.$any({ streamName: null, id: 'm2', globalPosition: 2 });

        assert.equal(rawCalls[0].bindings.entityId, 'u1-abc');
        assert.equal(rawCalls[1].bindings.entityId, '');
    });

    it('admin-event-types upserts type and category', async () => {
        const { db, rawCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createAdminEventTypesAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.equal(sub.streamName, '$all');
        assert.equal(sub.subscriberId, 'aggregators:admin-event-types');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.$any({
            type: 'Registered',
            streamName: 'identity-u1',
            id: 'm1',
            globalPosition: 10,
        });
        assert.deepEqual(rawCalls[0].bindings, {
            type: 'Registered',
            category: 'identity',
            messageId: 'm1',
            globalPosition: 10,
        });
    });

    it('admin-streams upserts stream metadata', async () => {
        const { db, rawCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createAdminStreamsAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.equal(sub.streamName, '$all');
        assert.equal(sub.subscriberId, 'aggregators:admin-streams');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.$any({ streamName: 'identity-u1', id: 'm1', globalPosition: 11 });
        assert.deepEqual(rawCalls[0].bindings, {
            streamName: 'identity-u1',
            id: 'm1',
            globalPosition: 11,
        });
    });

    it('admin-subscriber-positions handles Read and PositionReset', async () => {
        const { db, rawCalls } = createFakeKnex();
        const messageStore = createFakeMessageStore();
        const agg = createAdminSubscriberPositionsAggregator({ db, messageStore });
        const sub = messageStore.subscriptions[0];

        assert.equal(sub.streamName, 'subscriberPosition');
        assert.equal(sub.subscriberId, 'aggregators:admin-subscriber-positions');
        agg.start();
        assert.equal(sub.started, true);

        await sub.handlers.Read({
            streamName: 'subscriberPosition-agg:home-page',
            globalPosition: 12,
            data: { position: 5, lastMessageId: 'm5' },
        });
        await sub.handlers.PositionReset({
            streamName: 'subscriberPosition-agg:home-page',
            globalPosition: 13,
            data: { position: 0, lastMessageId: 'm6' },
        });

        assert.deepEqual(rawCalls[0].bindings, {
            subscriberId: 'agg:home-page',
            position: 5,
            lastMessageGlobalPosition: 12,
            lastMessageId: 'm5',
        });
        assert.deepEqual(rawCalls[1].bindings, {
            subscriberId: 'agg:home-page',
            position: 0,
            lastMessageGlobalPosition: 13,
            lastMessageId: 'm6',
        });
    });
});
