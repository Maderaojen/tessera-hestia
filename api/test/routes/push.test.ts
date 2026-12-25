import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server.js';
import { issueSessionToken } from '../../src/auth/index.js';
import { NOTICE_KEY_REQUESTS_PER_MINUTE, noticeKeyGuard } from '../../src/push/noticeKeyGuard.js';

const notice = vi.hoisted(() => ({ title: 't', body: 'b', url: '/session/s1', tag: 's1:reply', kind: 'finished', createdAt: '2026-11-10T00:00:00.000Z' }));

// The store is mocked; which transport takes a body is the real one's (push/transports.ts).
vi.mock('../../src/push/index.js', async () => {
  const { parseReference, parseSubscription } = await vi.importActual<typeof import('../../src/push/transports.js')>('../../src/push/transports.js');
  return {
    publicKey: vi.fn(async () => 'public-key'),
    subscribe: vi.fn(async (body: unknown) => {
      const parsed = parseSubscription(body);
      return 'error' in parsed
        ? { invalid: parsed.error }
        : { noticeKey: parsed.fetchesNotices ? 'k'.repeat(43) : null, actionKey: parsed.actsOnNotices ? 'a'.repeat(43) : null };
    }),
    subscriptionRef: vi.fn((body: unknown) => parseReference(body)),
    unsubscribe: vi.fn(async () => {}),
    preferences: vi.fn(async (ref: string, changes: object) => (
      ref === 'https://push.example/none' ? null : { level: 'all', finishedMinMinutes: 0, ...changes }
    )),
    notePresence: vi.fn(),
    getNotice: vi.fn((id: string) => (id === 'n1' ? notice : null)),
    noticeByKey: vi.fn(async (id: string, key: string) => (key !== 'k'.repeat(43) ? 'denied' : id === 'n1' ? notice : null)),
    noticeForActionKey: vi.fn(async (id: string, key: string) => (key !== 'a'.repeat(43) ? 'denied' : id === 'n1' ? notice : null)),
  };
});

// What answering does is services/noticeActions.ts's (its own tests); here, who may and how it's said.
vi.mock('../../src/services/noticeActions.js', () => ({
  answerNotice: vi.fn(async (id: string) => (id === 'n1' ? 'done' : 'not_found')),
}));
const noticeActions = await import('../../src/services/noticeActions.js');

const push = await import('../../src/push/index.js');

let auth: string;
beforeEach(() => {
  auth = `Bearer ${issueSessionToken()}`;
});
afterEach(() => {
  vi.clearAllMocks();
});

describe('/api/push', () => {
  it('hands out the public key, only when logged in', async () => {
    const app = createApp();
    expect((await request(app).get('/api/push/key')).status).toBe(401);
    const res = await request(app).get('/api/push/key').set('Authorization', auth);
    expect(res.body).toEqual({ publicKey: 'public-key' });
  });

  it('subscribes a browser, refusing a malformed subscription', async () => {
    const app = createApp();
    const subscription = { endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' } };
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send(subscription)).status).toBe(204);
    expect(push.subscribe).toHaveBeenCalledWith(subscription, { hostId: undefined, loginSession: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send({ endpoint: 'nope' })).status).toBe(400);
  });

  it('keeps the frontend\'s id for this host, refusing one that isn\'t URL-safe', async () => {
    const app = createApp();
    const subscription = { endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' } };
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send({ ...subscription, hostId: 'lab-1' })).status).toBe(204);
    expect(push.subscribe).toHaveBeenCalledWith({ ...subscription, hostId: 'lab-1' }, { hostId: 'lab-1', loginSession: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send({ ...subscription, hostId: '../x?y' })).status).toBe(400);
  });

  it('unsubscribes a browser', async () => {
    const res = await request(createApp()).post('/api/push/subscriptions/remove').set('Authorization', auth).send({ endpoint: 'https://push.example/a' });
    expect(res.status).toBe(204);
    expect(push.unsubscribe).toHaveBeenCalledWith('https://push.example/a');
    expect((await request(createApp()).post('/api/push/subscriptions/remove').set('Authorization', auth).send({ neither: 1 })).status).toBe(400);
  });

  it('subscribes the app through its relay, only to an https endpoint', async () => {
    const app = createApp();
    const relay = { endpoint: 'https://relay.example/v1/send', credential: 'sealed' };
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send({ relay, hostId: 'lab-1' })).status).toBe(204);
    expect(push.subscribe).toHaveBeenCalledWith({ relay, hostId: 'lab-1' }, { hostId: 'lab-1', loginSession: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const plain = { relay: { ...relay, endpoint: 'http://relay.example/v1/send' } };
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send(plain)).status).toBe(400);
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send({ relay: { ...relay, credential: '' } })).status).toBe(400);
  });

  it('keeps the reminder version an app shows', async () => {
    const relay = { endpoint: 'https://relay.example/v1/send', credential: 'sealed' };
    const app = createApp();
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send({ relay, hostId: 'lab-1', reminders: 1 })).status).toBe(204);
    expect(push.subscribe).toHaveBeenCalledWith({ relay, hostId: 'lab-1', reminders: 1 }, { hostId: 'lab-1', loginSession: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await request(app).post('/api/push/subscriptions').set('Authorization', auth).send({ relay, reminders: 0.5 })).status).toBe(400);
  });

  it('answers what a reminder was about, only when logged in, and 404 once it has lapsed', async () => {
    const app = createApp();
    expect((await request(app).get('/api/push/notices/n1')).status).toBe(401);
    const res = await request(app).get('/api/push/notices/n1').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.notice).toMatchObject({ title: 't', body: 'b', url: '/session/s1', kind: 'finished' });
    const lapsed = await request(app).get('/api/push/notices/n2').set('Authorization', auth);
    expect(lapsed.status).toBe(404);
    expect(lapsed.body.code ?? lapsed.body.error).toBe('push_notice_not_found');
  });

  it('hands an app that fetches in the background its notice key', async () => {
    const relay = { endpoint: 'https://relay.example/v1/send', credential: 'sealed' };
    const res = await request(createApp()).post('/api/push/subscriptions').set('Authorization', auth).send({ relay, hostId: 'lab-1', reminders: 2 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ noticeKey: 'k'.repeat(43) });
    expect(push.subscribe).toHaveBeenCalledWith({ relay, hostId: 'lab-1', reminders: 2 }, { hostId: 'lab-1', loginSession: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // The way it says so now (capability push_notice_keys); `reminders` stays the version.
    const now = await request(createApp()).post('/api/push/subscriptions').set('Authorization', auth).send({ relay, hostId: 'lab-1', reminders: 1, appFetches: true });
    expect(now.body).toEqual({ noticeKey: 'k'.repeat(43) });
    const later = await request(createApp()).post('/api/push/subscriptions').set('Authorization', auth).send({ relay, hostId: 'lab-1', reminders: 2, appFetches: false });
    expect(later.status).toBe(204);
  });

  it('answers a notice to its notice key without a login, and only to a key this host holds', async () => {
    const app = createApp();
    const get = (id: string, key: string) => request(app).get(`/api/push/notices/${id}`).set('x-hestia-notice-key', key);
    const res = await get('n1', 'k'.repeat(43));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ notice });
    expect(res.headers['cache-control']).toBe('no-store');
    const wrong = await get('n1', 'w'.repeat(43));
    expect(wrong.status).toBe(401);
    expect(wrong.body.code ?? wrong.body.error).toBe('push_notice_key_invalid');
    // Malformed: refused before any lookup.
    expect((await get('n1', 'short')).status).toBe(401);
    expect((await get('n1', 'bad key with spaces and more than sixteen')).status).toBe(401);
    expect(push.noticeByKey).toHaveBeenCalledTimes(2);
    const lapsed = await get('n2', 'k'.repeat(43));
    expect(lapsed.status).toBe(404);
    expect(lapsed.body.code ?? lapsed.body.error).toBe('push_notice_not_found');
  });

  it('lets each source read a few notices a minute with a key, and logs each refused key with a count but not the key', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const app = createApp();
      const get = (key: string) => request(app).get('/api/push/notices/n1').set('x-hestia-notice-key', key);
      const wrong = 'w'.repeat(43);
      expect((await get(wrong)).status).toBe(401);
      expect((await get(wrong)).status).toBe(401);
      const lines = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('push_notice_key_invalid'));
      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatch(/2 refused since start/);
      expect(lines.join('\n')).not.toContain(wrong);
      for (let i = 2; i < NOTICE_KEY_REQUESTS_PER_MINUTE; i += 1) await get('k'.repeat(43));
      const limited = await get('k'.repeat(43));
      expect(limited.status).toBe(429);
      expect(limited.body.code).toBe('rate_limited');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      // Only the key's route is limited: a logged-in read goes on.
      expect((await request(app).get('/api/push/notices/n1').set('Authorization', auth)).status).toBe(200);
    } finally {
      warn.mockRestore();
    }
  });

  it('reads nothing else with a notice key: every other route still wants the login', async () => {
    const app = createApp();
    const key = 'k'.repeat(43);
    expect((await request(app).get('/api/push/key').set('x-hestia-notice-key', key)).status).toBe(401);
    expect((await request(app).get('/api/sessions').set('x-hestia-notice-key', key)).status).toBe(401);
    expect((await request(app).post('/api/push/subscriptions/remove').set('x-hestia-notice-key', key).send({ credential: 'sealed' })).status).toBe(401);
  });

  it('hands an app that answers from the notification an action key beside its notice key', async () => {
    const relay = { endpoint: 'https://relay.example/v1/send', credential: 'sealed' };
    const res = await request(createApp()).post('/api/push/subscriptions').set('Authorization', auth).send({ relay, reminders: 1, appFetches: true, appActs: true });
    expect(res.body).toEqual({ noticeKey: 'k'.repeat(43), actionKey: 'a'.repeat(43) });
  });

  it('answers a notice with its action key without a login, and only with a key this host holds', async () => {
    const app = createApp();
    const act = (id: string, key: string, body: object = { action: 'allow', requestId: 'tap-0001' }) => (
      request(app).post(`/api/push/notices/${id}/actions`).set('x-hestia-action-key', key).send(body)
    );
    const res = await act('n1', 'a'.repeat(43));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ action: 'allow', done: true });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(noticeActions.answerNotice).toHaveBeenCalledWith('n1', { action: 'allow', requestId: 'tap-0001' });
    // The notice key reads; it doesn't answer.
    const wrong = await act('n1', 'k'.repeat(43));
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('push_action_key_invalid');
    expect((await act('n2', 'a'.repeat(43))).body.code).toBe('push_notice_not_found');
    // A malformed body, an unknown action, a reply too long: 400, nothing answered.
    vi.mocked(noticeActions.answerNotice).mockClear();
    expect((await act('n1', 'a'.repeat(43), { action: 'allow' })).status).toBe(400);
    expect((await act('n1', 'a'.repeat(43), { action: 'maybe', requestId: 'tap-0001' })).status).toBe(400);
    expect((await act('n1', 'a'.repeat(43), { action: 'reply', text: 'x'.repeat(2001), requestId: 'tap-0001' })).status).toBe(400);
    expect(noticeActions.answerNotice).not.toHaveBeenCalled();
    // The action key reads nothing.
    expect((await request(app).get('/api/push/notices/n1').set('x-hestia-action-key', 'a'.repeat(43))).status).toBe(401);
    expect((await request(app).get('/api/sessions').set('x-hestia-action-key', 'a'.repeat(43))).status).toBe(401);
  });

  it('says why a notice wasn\'t answered, by a fixed code', async () => {
    const app = createApp();
    const cases = [
      ['unavailable', 409, 'push_notice_action_unavailable'],
      ['resolved', 409, 'push_notice_resolved'],
      ['answered', 409, 'push_notice_answered'],
      ['unconfirmed', 409, 'push_notice_action_unconfirmed'],
    ] as const;
    for (const [outcome, status, code] of cases) {
      vi.mocked(noticeActions.answerNotice).mockResolvedValueOnce(outcome);
      const res = await request(app).post('/api/push/notices/n1/actions').set('x-hestia-action-key', 'a'.repeat(43)).send({ action: 'deny', requestId: 'tap-0001' });
      expect([res.status, res.body.code]).toEqual([status, code]);
    }
  });

  it('answers a notice with a login too, and not without one', async () => {
    const app = createApp();
    const body = { action: 'reply', text: 'ok', requestId: 'tap-0001' };
    expect((await request(app).post('/api/push/notices/n1/actions').send(body)).status).toBe(401);
    const res = await request(app).post('/api/push/notices/n1/actions').set('Authorization', auth).send(body);
    expect(res.body).toEqual({ action: 'reply', done: true });
  });

  it('unsubscribes the app by its credential', async () => {
    const res = await request(createApp()).post('/api/push/subscriptions/remove').set('Authorization', auth).send({ credential: 'sealed' });
    expect(res.status).toBe(204);
    expect(push.unsubscribe).toHaveBeenCalledWith('relay:sealed');
  });

  it("reads and changes a subscription's preferences, refusing an unknown level or length", async () => {
    const app = createApp();
    const post = (body: object) => request(app).post('/api/push/subscriptions/preferences').set('Authorization', auth).send(body);
    expect((await post({ endpoint: 'https://push.example/a' })).body).toEqual({ preferences: { level: 'all', finishedMinMinutes: 0 } });
    const changed = await post({ credential: 'sealed', preferences: { level: 'needs_me', finishedMinMinutes: 5 } });
    expect(changed.body).toEqual({ preferences: { level: 'needs_me', finishedMinMinutes: 5 } });
    expect(push.preferences).toHaveBeenLastCalledWith('relay:sealed', { level: 'needs_me', finishedMinMinutes: 5 });
    const missing = await post({ endpoint: 'https://push.example/none' });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('push_subscription_not_found');
    expect((await post({ endpoint: 'https://push.example/a', preferences: { level: 'loud' } })).status).toBe(400);
    expect((await post({ endpoint: 'https://push.example/a', preferences: { finishedMinMinutes: 7 } })).status).toBe(400);
    expect((await post({ preferences: {} })).status).toBe(400);
  });

  it("takes a screen's report of the session it shows", async () => {
    const app = createApp();
    const post = (body: object) => request(app).post('/api/push/presence').set('Authorization', auth).send(body);
    expect((await post({ viewerId: 'viewer-123', sessionId: 's1' })).status).toBe(204);
    expect(push.notePresence).toHaveBeenLastCalledWith('viewer-123', 's1');
    expect((await post({ viewerId: 'viewer-123', sessionId: null })).status).toBe(204);
    expect(push.notePresence).toHaveBeenLastCalledWith('viewer-123', null);
    expect((await post({ viewerId: 'x', sessionId: 's1' })).status).toBe(400);
    expect((await request(app).post('/api/push/presence').send({ viewerId: 'viewer-123', sessionId: 's1' })).status).toBe(401);
  });
});

describe('noticeKeyGuard', () => {
  it('opens a new window a minute after the last one began', () => {
    let now = 0;
    const guard = noticeKeyGuard({ perMinute: 2, now: () => now });
    expect([guard.take('a'), guard.take('a'), guard.take('a')]).toEqual([0, 0, 60]);
    expect(guard.take('b')).toBe(0);
    now = 45_000;
    expect(guard.take('a')).toBe(15);
    now = 60_000;
    expect(guard.take('a')).toBe(0);
  });
});
