process.env.NODE_ENV = 'test';
process.env.ENABLE_DEBUG = 'false';
process.env.MESSAGE_STORE_CONNECTION_STRING = 'postgres://localhost:5432/message_store';
process.env.EMAIL_DIRECTORY = '/tmp/videos-app-test-emails';
process.env.SYSTEM_SENDER_EMAIL_ADDRESS = 'system@example.com';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Bluebird = require('bluebird');
const { validate: validateUuid } = require('uuid');
const createPickupTransport = require('nodemailer-pickup-transport');
const createMessageStore = require('@jahid90/lib-message-store');

const env = require('../src/env');
const createConfig = require('../src/config');
const createPostgresClient = require('../src/postgres-client');
const createVideoPublishingComponent = require('../src/video-publishing');
const createIdentityComponent = require('../src/identity');
const writeSendCommand = require('../src/identity/write-send-command');
const renderRegistrationEmail = require('../src/identity/render-registration-email');
const createSendEmailComponent = require('../src/send-email');
const createAdminComponent = require('../src/admin');

const createFakeMessageStore = (initialStreams = {}) => {
    const subscriptions = [];
    const written = [];

    return {
        subscriptions,
        written,
        createSubscription: (opts) => {
            const sub = { ...opts, started: false };
            subscriptions.push(sub);
            return {
                start: () => {
                    sub.started = true;
                },
            };
        },
        fetch: (streamName, projection) => {
            const events = initialStreams[streamName] || [];
            const state = events.reduce((acc, event) => {
                if (typeof projection[event.type] === 'function') {
                    return projection[event.type](acc, event);
                }
                return acc;
            }, projection.$init());
            return Bluebird.resolve(state);
        },
        write: (streamName, message) => {
            written.push({ streamName, message });
            return Bluebird.resolve();
        },
    };
};

describe('components config smoke', () => {
    it('loads config and wires runtime dependencies without connecting to postgres', () => {
        assert.equal(typeof createConfig, 'function');
        assert.equal(typeof env.version, 'string');

        const pgClient = createPostgresClient({
            connectionString: env.messageStoreConnectionString,
        });
        assert.equal(typeof pgClient.query, 'function');
        assert.equal(typeof pgClient.stop, 'function');

        const transport = createPickupTransport({
            directory: env.emailDirectory,
        });
        assert.equal(typeof transport, 'object');
        assert.equal(typeof transport.send, 'function');

        const store = createMessageStore({ driver: 'in-memory' });
        assert.equal(typeof store.createSubscription, 'function');
        assert.equal(typeof store.write, 'function');
        assert.equal(typeof store.read, 'function');
        assert.equal(typeof store.project, 'function');
    });
});

describe('video-publishing component', () => {
    it('registers subscription and starts it', () => {
        const messageStore = createFakeMessageStore();
        const component = createVideoPublishingComponent({ messageStore });

        assert.equal(messageStore.subscriptions.length, 1);
        const sub = messageStore.subscriptions[0];
        assert.equal(sub.streamName, 'videoPublishing:command');
        assert.equal(sub.subscriberId, 'components:video-publishing');
        assert.equal(sub.started, false);

        component.start();
        assert.equal(sub.started, true);
    });

    it('PublishVideo writes VideoPublished on empty stream and skips when already attempted', async () => {
        const command = {
            streamName: 'videoPublishing:command-v1',
            globalPosition: 1,
            metadata: { traceId: 't1', userId: 'u1' },
            data: {
                videoId: 'v1',
                ownerId: 'u1',
                sourceUri: 'https://example.com/src.mp4',
            },
        };

        const store = createFakeMessageStore();
        createVideoPublishingComponent({ messageStore: store });
        await store.subscriptions[0].handlers.PublishVideo(command);

        assert.equal(store.written.length, 1);
        const { streamName, message } = store.written[0];
        assert.equal(streamName, 'videoPublishing-v1');
        assert.equal(message.type, 'VideoPublished');
        assert.equal(validateUuid(message.id), true);
        assert.equal(message.data.videoId, 'v1');
        assert.equal(message.data.ownerId, 'u1');
        assert.equal(message.data.sourceUri, 'https://example.com/src.mp4');
        assert.ok(message.data.transcodedUri);

        const existingStore = createFakeMessageStore({
            'videoPublishing-v1': [
                {
                    type: 'VideoPublished',
                    globalPosition: 1,
                    data: command.data,
                },
            ],
        });
        createVideoPublishingComponent({ messageStore: existingStore });
        await existingStore.subscriptions[0].handlers.PublishVideo(command);
        assert.equal(existingStore.written.length, 0);
    });

    it('NameVideo writes VideoNamed, rejects empty name, and skips older globalPosition', async () => {
        const validCommand = {
            streamName: 'videoPublishing:command-v1',
            globalPosition: 2,
            metadata: { traceId: 't2', userId: 'u1' },
            data: { videoId: 'v1', name: 'My Video' },
        };

        const okStore = createFakeMessageStore();
        createVideoPublishingComponent({ messageStore: okStore });
        await okStore.subscriptions[0].handlers.NameVideo(validCommand);
        assert.equal(okStore.written.length, 1);
        assert.equal(okStore.written[0].streamName, 'videoPublishing-v1');
        assert.equal(okStore.written[0].message.type, 'VideoNamed');
        assert.equal(okStore.written[0].message.data.name, 'My Video');

        const invalidStore = createFakeMessageStore();
        createVideoPublishingComponent({ messageStore: invalidStore });
        await invalidStore.subscriptions[0].handlers.NameVideo({
            ...validCommand,
            data: { videoId: 'v1', name: '' },
        });
        assert.equal(invalidStore.written.length, 1);
        assert.equal(invalidStore.written[0].message.type, 'VideoNameRejected');
        assert.ok(invalidStore.written[0].message.data.reason);

        const staleStore = createFakeMessageStore({
            'videoPublishing-v1': [
                { type: 'VideoNamed', globalPosition: 10, data: { name: 'Newer' } },
            ],
        });
        createVideoPublishingComponent({ messageStore: staleStore });
        await staleStore.subscriptions[0].handlers.NameVideo({
            ...validCommand,
            globalPosition: 5,
        });
        assert.equal(staleStore.written.length, 0);
    });

    it('DescribeVideo writes VideoDescribed and rejects empty description', async () => {
        const validCommand = {
            streamName: 'videoPublishing:command-v1',
            globalPosition: 3,
            metadata: { traceId: 't3', userId: 'u1' },
            data: { videoId: 'v1', description: 'A helpful video' },
        };

        const okStore = createFakeMessageStore();
        createVideoPublishingComponent({ messageStore: okStore });
        await okStore.subscriptions[0].handlers.DescribeVideo(validCommand);
        assert.equal(okStore.written.length, 1);
        assert.equal(okStore.written[0].streamName, 'videoPublishing-v1');
        assert.equal(okStore.written[0].message.type, 'VideoDescribed');
        assert.equal(okStore.written[0].message.data.description, 'A helpful video');

        const invalidStore = createFakeMessageStore();
        createVideoPublishingComponent({ messageStore: invalidStore });
        await invalidStore.subscriptions[0].handlers.DescribeVideo({
            ...validCommand,
            data: { videoId: 'v1', description: '' },
        });
        assert.equal(invalidStore.written.length, 1);
        assert.equal(invalidStore.written[0].message.type, 'VideoDescriptionRejected');
        assert.ok(invalidStore.written[0].message.data.reason);
    });
});

describe('identity component', () => {
    it('registers all 3 subscriptions and starts them', () => {
        const messageStore = createFakeMessageStore();
        const component = createIdentityComponent({ messageStore });

        assert.equal(messageStore.subscriptions.length, 3);
        const byId = Object.fromEntries(messageStore.subscriptions.map((s) => [s.subscriberId, s]));
        assert.equal(byId['components:identity:command'].streamName, 'identity:command');
        assert.equal(byId['components:identity'].streamName, 'identity');
        assert.equal(byId['components:identity:sendEmailEvents'].streamName, 'sendEmail');
        assert.equal(byId['components:identity:sendEmailEvents'].originStreamName, 'identity');

        component.start();
        messageStore.subscriptions.forEach((s) => assert.equal(s.started, true));
    });

    it('Register writes Registered once and skips duplicates', async () => {
        const command = {
            streamName: 'identity:command-u1',
            globalPosition: 1,
            metadata: { traceId: 't1', userId: 'u1' },
            data: { userId: 'u1', email: 'u1@example.com', passwordHash: 'hash' },
        };

        const store = createFakeMessageStore();
        createIdentityComponent({ messageStore: store });
        await store.subscriptions[0].handlers.Register(command);

        assert.equal(store.written.length, 1);
        assert.equal(store.written[0].streamName, 'identity-u1');
        assert.equal(store.written[0].message.type, 'Registered');
        assert.equal(store.written[0].message.data.email, 'u1@example.com');

        const existingStore = createFakeMessageStore({
            'identity-u1': [{ type: 'Registered', data: command.data }],
        });
        createIdentityComponent({ messageStore: existingStore });
        await existingStore.subscriptions[0].handlers.Register(command);
        assert.equal(existingStore.written.length, 0);
    });

    it('LockAccount writes AccountLocked once and skips when already locked', async () => {
        const command = {
            streamName: 'identity:command-u1',
            globalPosition: 2,
            metadata: { traceId: 't2', userId: 'u1' },
            data: { userId: 'u1', lockedTime: '2026-12-30T00:00:00Z' },
        };

        const store = createFakeMessageStore();
        createIdentityComponent({ messageStore: store });
        await store.subscriptions[0].handlers.LockAccount(command);

        assert.equal(store.written.length, 1);
        assert.equal(store.written[0].streamName, 'identity-u1');
        assert.equal(store.written[0].message.type, 'AccountLocked');
        assert.equal(store.written[0].message.data.lockedTime, '2026-12-30T00:00:00Z');

        const lockedStore = createFakeMessageStore({
            'identity-u1': [{ type: 'AccountLocked', data: command.data }],
        });
        createIdentityComponent({ messageStore: lockedStore });
        await lockedStore.subscriptions[0].handlers.LockAccount(command);
        assert.equal(lockedStore.written.length, 0);
    });

    it('sendEmail Sent handler parses hyphenated identityId and skips duplicates', async () => {
        const event = {
            streamName: 'sendEmail-e1',
            globalPosition: 4,
            metadata: {
                originStreamName: 'identity-user-123-abc',
                traceId: 't4',
                userId: 'user-123-abc',
            },
            data: { emailId: 'e1' },
        };

        const store = createFakeMessageStore();
        createIdentityComponent({ messageStore: store });
        const sendEmailSub = store.subscriptions.find((s) => s.streamName === 'sendEmail');
        await sendEmailSub.handlers.Sent(event);

        assert.equal(store.written.length, 1);
        assert.equal(store.written[0].streamName, 'identity-user-123-abc');
        assert.equal(store.written[0].message.type, 'RegistrationEmailSent');
        assert.equal(store.written[0].message.data.userId, 'user-123-abc');

        const dupStore = createFakeMessageStore({
            'identity-user-123-abc': [{ type: 'RegistrationEmailSent', data: { userId: 'user-123-abc' } }],
        });
        createIdentityComponent({ messageStore: dupStore });
        const dupSub = dupStore.subscriptions.find((s) => s.streamName === 'sendEmail');
        await dupSub.handlers.Sent(event);
        assert.equal(dupStore.written.length, 0);
    });

    it('writeSendCommand produces deterministic uuidv5 emailId and command stream', async () => {
        const storeA = createFakeMessageStore();
        const storeB = createFakeMessageStore();
        const baseContext = {
            event: { metadata: { traceId: 't5', userId: 'u5' } },
            identity: { id: 'u5', email: 'test@example.com' },
            email: { subject: 'Welcome', text: 'Hi', html: '<h1>Hi</h1>' },
        };

        await writeSendCommand({ ...baseContext, messageStore: storeA });
        await writeSendCommand({ ...baseContext, messageStore: storeB });

        assert.equal(storeA.written.length, 1);
        const cmdA = storeA.written[0];
        const cmdB = storeB.written[0];
        assert.equal(cmdA.streamName, cmdB.streamName);
        assert.equal(cmdA.message.data.emailId, cmdB.message.data.emailId);
        assert.equal(validateUuid(cmdA.message.data.emailId), true);
        assert.equal(cmdA.streamName, `sendEmail:command-${cmdA.message.data.emailId}`);
        assert.equal(cmdA.message.type, 'Send');
        assert.equal(cmdA.message.metadata.originStreamName, 'identity-u5');
        assert.equal(cmdA.message.data.to, 'test@example.com');
    });

    it('renders registration email templates', async () => {
        assert.equal(typeof renderRegistrationEmail, 'function');
        const context = await renderRegistrationEmail({});
        assert.ok(context.email.subject.includes('Welcome'));
        assert.ok(context.email.html.includes('Welcome'));
    });
});

describe('send-email component', () => {
    const createMemoryTransport = (sendFn) => ({
        name: 'test',
        version: '1.0.0',
        send: sendFn,
    });

    it('sends email via transport and writes Sent event', async () => {
        const delivered = [];
        const transport = createMemoryTransport((mail, cb) => {
            delivered.push(mail.data);
            cb(null, { messageId: 'm1' });
        });
        const store = createFakeMessageStore();
        const component = createSendEmailComponent({
            messageStore: store,
            systemSenderEmailAddress: 'system@example.com',
            transport,
        });

        assert.equal(store.subscriptions[0].streamName, 'sendEmail:command');
        assert.equal(store.subscriptions[0].subscriberId, 'components:send-email');
        component.start();
        assert.equal(store.subscriptions[0].started, true);

        await store.subscriptions[0].handlers.Send({
            streamName: 'sendEmail:command-e1',
            globalPosition: 1,
            metadata: { originStreamName: 'identity-u1', traceId: 't1', userId: 'u1' },
            data: {
                emailId: 'e1',
                to: 'u1@example.com',
                subject: 'Hello',
                text: 'Body',
                html: '<p>Body</p>',
            },
        });

        assert.equal(delivered.length, 1);
        assert.equal(delivered[0].from, 'system@example.com');
        assert.equal(delivered[0].to, 'u1@example.com');
        assert.equal(store.written.length, 1);
        assert.equal(store.written[0].streamName, 'sendEmail-e1');
        assert.equal(store.written[0].message.type, 'Sent');
    });

    it('skips duplicate Send when Sent event already exists', async () => {
        let called = false;
        const transport = createMemoryTransport((mail, cb) => {
            called = true;
            cb(null, { messageId: 'm1' });
        });
        const store = createFakeMessageStore({
            'sendEmail-e1': [{ type: 'Sent', data: { emailId: 'e1' } }],
        });
        createSendEmailComponent({
            messageStore: store,
            systemSenderEmailAddress: 'system@example.com',
            transport,
        });

        await store.subscriptions[0].handlers.Send({
            streamName: 'sendEmail:command-e1',
            globalPosition: 1,
            metadata: { originStreamName: 'identity-u1', traceId: 't1', userId: 'u1' },
            data: { emailId: 'e1', to: 'u1@example.com', subject: 'Hi', text: 'Hi', html: 'Hi' },
        });

        assert.equal(called, false);
        assert.equal(store.written.length, 0);
    });

    it('writes Failed event when transport returns an error', async () => {
        const transport = createMemoryTransport((mail, cb) => {
            cb(new Error('smtp down'));
        });
        const store = createFakeMessageStore();
        createSendEmailComponent({
            messageStore: store,
            systemSenderEmailAddress: 'system@example.com',
            transport,
        });

        await store.subscriptions[0].handlers.Send({
            streamName: 'sendEmail:command-e2',
            globalPosition: 2,
            metadata: { originStreamName: 'identity-u2', traceId: 't2', userId: 'u2' },
            data: { emailId: 'e2', to: 'u2@example.com', subject: 'Hi', text: 'Hi', html: 'Hi' },
        });

        assert.equal(store.written.length, 1);
        assert.equal(store.written[0].streamName, 'sendEmail-e2');
        assert.equal(store.written[0].message.type, 'Failed');
        assert.equal(store.written[0].message.data.reason, 'smtp down');
    });
});

describe('admin component', () => {
    it('registers subscription, writes Read event, and skips older globalPosition', async () => {
        const command = {
            streamName: 'subscriberPosition:command-agg',
            globalPosition: 5,
            metadata: {
                subscriberId: 'aggregators:home-page',
                traceId: 't1',
                userId: 'system',
            },
            data: { position: 42, lastMessageId: 'msg-42' },
        };

        const store = createFakeMessageStore();
        const component = createAdminComponent({ messageStore: store });
        assert.equal(store.subscriptions[0].streamName, 'subscriberPosition:command');
        assert.equal(store.subscriptions[0].subscriberId, 'components:admin');
        component.start();
        assert.equal(store.subscriptions[0].started, true);

        await store.subscriptions[0].handlers.Read(command);
        assert.equal(store.written.length, 1);
        assert.equal(store.written[0].streamName, 'subscriberPosition-aggregators:home-page');
        assert.equal(store.written[0].message.type, 'Read');
        assert.equal(store.written[0].message.data.position, 42);
        assert.equal(store.written[0].message.data.lastMessageId, 'msg-42');

        const staleStore = createFakeMessageStore({
            'subscriberPosition-aggregators:home-page': [{ type: 'Read', globalPosition: 10 }],
        });
        createAdminComponent({ messageStore: staleStore });
        await staleStore.subscriptions[0].handlers.Read({ ...command, globalPosition: 3 });
        assert.equal(staleStore.written.length, 0);
    });
});
