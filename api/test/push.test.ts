import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendNotification = vi.fn();
vi.mock('web-push', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import('web-push') }>();
  return { default: { ...actual.default, sendNotification } };
});

let stateDir: string;
let push: typeof import('../src/push/index.js');

beforeEach(async () => {
  vi.resetModules();
  sendNotification.mockReset();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-push-test-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  push = await import('../src/push/index.js');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const subscription = (endpoint: string) => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } });
const message = { title: 't', body: 'b', url: '/session/s1', tag: 's1:reply' };

// Through the generic entry points, as routes/push.ts calls them.
// `fetching`: what an app that fetches notices in the background sends.
const fetching = { reminders: 1, appFetches: true } as const;
async function subscribeRelay(target: { endpoint: string; credential: string }, hostId?: string, reminders?: number | { reminders?: number; appFetches?: boolean }): Promise<string | null> {
  const fields = typeof reminders === 'number' ? { reminders } : reminders ?? {};
  const result = await push.subscribe({ relay: target, ...fields }, { hostId });
  if ('invalid' in result) throw new Error(result.invalid);
  return result.noticeKey;
}
const ref = (body: object): string => {
  const found = push.subscriptionRef(body);
  if (!found) throw new Error('names no subscription');
  return found;
};

describe('push', () => {
  it('makes its key pair once, readable by this user only', async () => {
    const key = await push.publicKey();
    expect(key.length).toBeGreaterThan(40);
    expect(await push.publicKey()).toBe(key);
    expect((await stat(path.join(stateDir, 'vapid.json'))).mode & 0o777).toBe(0o600);
  });

  it('makes only one key pair when the first callers arrive together', async () => {
    const [a, b] = await Promise.all([push.publicKey(), push.publicKey()]);
    expect(b).toBe(a);
    const stored = JSON.parse(await readFile(path.join(stateDir, 'vapid.json'), 'utf8')) as { publicKey: string };
    expect(stored.publicKey).toBe(a);
  });

  it('sends to every subscribed browser, and forgets one the push service says is gone', async () => {
    await push.subscribe(subscription('https://push.example/a'));
    await push.subscribe(subscription('https://push.example/b'));
    sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith('/b')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    });

    await push.sendToAll(message, { event: 'ledger.ask' });
    expect(sendNotification).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sendNotification.mock.calls[0]![1] as string)).toEqual(message);
    const stored = JSON.parse(await readFile(path.join(stateDir, 'push-subscriptions.json'), 'utf8')) as { endpoint: string }[];
    expect(stored.map((entry) => entry.endpoint)).toEqual(['https://push.example/a']);
  });

  it('tags each browser\'s link with the host id it subscribed under, so a tap opens that host', async () => {
    await push.subscribe(subscription('https://push.example/a'), { hostId: 'lab' });
    await push.subscribe(subscription('https://push.example/b'));
    sendNotification.mockResolvedValue(undefined);

    await push.sendToAll(message, { event: 'ledger.ask' });
    const sent = new Map(sendNotification.mock.calls.map(([sub, payload]) => [(sub as { endpoint: string }).endpoint, JSON.parse(payload as string) as { url: string }]));
    expect(sent.get('https://push.example/a')?.url).toBe('/session/s1?host=lab');
    expect(sent.get('https://push.example/b')?.url).toBe('/session/s1');
    // Only the subscription itself goes to web-push, not our bookkeeping.
    expect(sendNotification.mock.calls[0]![0]).toEqual(subscription('https://push.example/a'));
  });

  it('subscribes a browser once, and unsubscribes it', async () => {
    await push.subscribe(subscription('https://push.example/a'));
    await push.subscribe(subscription('https://push.example/a'));
    await push.unsubscribe(ref({ endpoint: 'https://push.example/a' }));
    await push.sendToAll(message, { event: 'ledger.ask' });
    expect(sendNotification).not.toHaveBeenCalled();
  });

  describe('relay subscriptions (the app)', () => {
    const relay = (credential: string) => ({ endpoint: 'https://relay.example/v1/send', credential });
    const fetchMock = vi.fn();

    beforeEach(() => {
      fetchMock.mockReset();
      vi.stubGlobal('fetch', fetchMock);
      // What the relay carried before reminders; those are below.
      process.env.HESTIA_PUSH_CONTENT = 'full';
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      delete process.env.HESTIA_PUSH_CONTENT;
    });

    const stored = async () => JSON.parse(await readFile(path.join(stateDir, 'push-subscriptions.json'), 'utf8')) as Array<{ endpoint?: string; relay?: { credential: string } }>;

    it('posts the credential and the message, its link tagged with the host, to the relay', async () => {
      await subscribeRelay(relay('cred-a'), 'lab');
      fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

      await push.sendToAll(message, { event: 'ledger.ask' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
      expect(url).toBe('https://relay.example/v1/send');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({ credential: 'cred-a', message: { ...message, url: '/session/s1?host=lab' } });
      expect(init.signal).toBeInstanceOf(AbortSignal);
      // No browser subscribed: the VAPID key pair isn't even made.
      await expect(stat(path.join(stateDir, 'vapid.json'))).rejects.toThrow();
    });

    it('sends to browsers and apps alike', async () => {
      await push.subscribe(subscription('https://push.example/a'));
      await subscribeRelay(relay('cred-a'));
      sendNotification.mockResolvedValue(undefined);
      fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

      await push.sendToAll(message, { event: 'ledger.ask' });
      expect(sendNotification).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('subscribes a device once per credential, and unsubscribes it without touching browsers', async () => {
      await push.subscribe(subscription('https://relay.example/v1/send'));
      await subscribeRelay(relay('cred-a'), 'lab');
      await subscribeRelay(relay('cred-a'), 'lab');
      await subscribeRelay(relay('cred-b'));
      expect((await stored()).filter((entry) => entry.relay).map((entry) => entry.relay!.credential)).toEqual(['cred-a', 'cred-b']);

      await push.unsubscribe(ref({ credential: 'cred-a' }));
      // The browser whose endpoint happens to equal the relay's stays.
      expect((await stored()).map((entry) => entry.relay?.credential ?? entry.endpoint)).toEqual(['https://relay.example/v1/send', 'cred-b']);
    });

    it('forgets a device the relay says is gone (410), and keeps it through a relay that is down', async () => {
      await subscribeRelay(relay('gone'));
      await subscribeRelay(relay('down'));
      await subscribeRelay(relay('slow'));
      fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
        const { credential } = JSON.parse(init.body as string) as { credential: string };
        if (credential === 'gone') return new Response(null, { status: 410 });
        if (credential === 'down') return new Response(null, { status: 502 });
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await push.sendToAll(message, { event: 'ledger.ask' });
      expect((await stored()).map((entry) => entry.relay!.credential)).toEqual(['down', 'slow']);
      expect(warn).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    });
  });

  describe('reminders in place of the notice (HESTIA_PUSH_CONTENT)', () => {
    const relay = (credential: string) => ({ endpoint: 'https://relay.example/v1/send', credential });
    const fetchMock = vi.fn();
    const bodies = () => fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, unknown>);
    const approval = { event: 'session.approval' as const, sessionId: 'session-7f3a' };
    const secretive = { title: 'Refactor the billing module', body: 'Claude is waiting for your confirmation', url: '/session/session-7f3a', tag: 'session-7f3a:approval' };
    const secrets = [secretive.title, secretive.body, 'session-7f3a'];

    beforeEach(() => {
      fetchMock.mockReset();
      fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);
      delete process.env.HESTIA_PUSH_CONTENT;
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      delete process.env.HESTIA_PUSH_CONTENT;
    });

    it('by default gives the relay only a reminder, and keeps the notice for the app to fetch', async () => {
      await subscribeRelay(relay('cred-a'), 'lab', 1);
      await push.sendToAll(secretive, approval);
      const [body] = bodies();
      expect(Object.keys(body!).sort()).toEqual(['credential', 'reminder']);
      const reminder = body!.reminder as { v: number; id: string; kind: string; hostId: string; collapse: string };
      expect(reminder).toEqual({ v: 1, id: expect.any(String), kind: 'approval', hostId: 'lab', collapse: expect.any(String) });
      // Nothing of the session or its text reaches the relay.
      const sent = JSON.stringify(body);
      for (const secret of secrets) expect(sent).not.toContain(secret);
      expect(push.getNotice(reminder.id)).toEqual({ ...secretive, kind: 'approval', tier: 'needs_me', thread: 'session:session-7f3a', createdAt: expect.any(String) });
    });

    it('gives the same chat\'s same kind of notification the same collapse key, and another chat another', async () => {
      await subscribeRelay(relay('cred-a'), 'lab', 1);
      await push.sendToAll(message, approval);
      await push.sendToAll(message, approval);
      await push.sendToAll({ ...message, tag: 's2:reply' }, approval);
      const [a, b, c] = bodies().map((body) => (body.reminder as { collapse: string; id: string }));
      expect(b!.collapse).toBe(a!.collapse);
      expect(c!.collapse).not.toBe(a!.collapse);
      expect(b!.id).not.toBe(a!.id);
    });

    it('gives an app from before reminders a plain text that says only what kind of thing happened', async () => {
      await subscribeRelay(relay('old-app'), 'lab');
      await push.sendToAll(secretive, approval);
      const [body] = bodies();
      const plain = body!.message as { title: string; body: string; url: string; tag: string };
      expect(body!.reminder).toBeUndefined();
      expect(plain.url).toBe('/?host=lab');
      for (const secret of secrets) expect(JSON.stringify(body)).not.toContain(secret);
      expect(plain.body.length).toBeGreaterThan(0);
    });

    it('falls back to the plain text through a relay that does not take reminders, and stops trying it for a while', async () => {
      await subscribeRelay(relay('cred-a'), 'lab', 1);
      fetchMock.mockImplementation(async (_url: string, init: RequestInit) => (
        new Response(null, { status: 'reminder' in (JSON.parse(init.body as string) as object) ? 400 : 204 })
      ));
      await push.sendToAll(message, approval);
      expect(bodies().map((body) => Object.keys(body).sort().join())).toEqual(['credential,reminder', 'credential,message']);
      fetchMock.mockClear();
      await push.sendToAll(message, approval);
      expect(bodies().map((body) => Object.keys(body).sort().join())).toEqual(['credential,message']);
    });

    it('keeps a subscription through a relay that is down, and forgets one it says is gone', async () => {
      await subscribeRelay(relay('down'), 'lab', 1);
      await subscribeRelay(relay('gone'), 'lab', 1);
      fetchMock.mockImplementation(async (_url: string, init: RequestInit) => (
        new Response(null, { status: (JSON.parse(init.body as string) as { credential: string }).credential === 'gone' ? 410 : 502 })
      ));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await push.sendToAll(message, approval);
      warn.mockRestore();
      // A 502 is not taken for a relay without reminders: no plain retry.
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const stored = JSON.parse(await readFile(path.join(stateDir, 'push-subscriptions.json'), 'utf8')) as Array<{ relay: { credential: string } }>;
      expect(stored.map((entry) => entry.relay.credential)).toEqual(['down']);
    });

    it('still gives browsers the whole notice: Web Push is encrypted end to end', async () => {
      await push.subscribe(subscription('https://push.example/a'), { hostId: 'lab' });
      sendNotification.mockResolvedValue(undefined);
      await push.sendToAll(message, approval);
      expect(JSON.parse(sendNotification.mock.calls[0]![1] as string)).toEqual({ ...message, url: '/session/s1?host=lab' });
    });

    it('sends the whole notice to the relay when set to full', async () => {
      process.env.HESTIA_PUSH_CONTENT = 'full';
      await subscribeRelay(relay('cred-a'), 'lab', 1);
      await push.sendToAll(message, approval);
      expect(bodies()).toEqual([{ credential: 'cred-a', message: { ...message, url: '/session/s1?host=lab' } }]);
    });

    it('marks reminders for an app that fetches in the background, and only for it', async () => {
      await subscribeRelay(relay('fetches'), 'lab', fetching);
      await subscribeRelay(relay('shows'), 'lab', 1);
      await push.sendToAll(secretive, approval);
      const byCredential = Object.fromEntries(bodies().map((body) => [body.credential, body.reminder as Record<string, unknown>]));
      expect(byCredential.fetches!.appFetches).toBe(true);
      expect(byCredential.shows!.appFetches).toBeUndefined();
      for (const secret of secrets) expect(JSON.stringify(bodies())).not.toContain(secret);
    });

    it('hands an app that fetches in the background a notice key, which reads notices until its subscription goes', async () => {
      expect(await subscribeRelay(relay('shows'), 'lab', 1)).toBeNull();
      const key = await subscribeRelay(relay('fetches'), 'lab', fetching);
      expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
      await push.sendToAll(secretive, approval);
      const id = (bodies()[0]!.reminder as { id: string }).id;
      expect(await push.noticeByKey(id, key!)).toEqual({ ...secretive, kind: 'approval', tier: 'needs_me', thread: expect.any(String), createdAt: expect.any(String) });
      expect(await push.noticeByKey(id, 'not-a-key')).toBe('denied');
      expect(await push.noticeByKey(id, '')).toBe('denied');
      expect(await push.noticeByKey('lapsed', key!)).toBeNull();
      // Only its digest is stored.
      const stored = await readFile(path.join(stateDir, 'push-subscriptions.json'), 'utf8');
      expect(stored).not.toContain(key!);
      // Subscribing again replaces the key; turning off revokes it.
      const next = await subscribeRelay(relay('fetches'), 'lab', fetching);
      expect(next).not.toBe(key);
      expect(await push.noticeByKey(id, key!)).toBe('denied');
      expect(await push.noticeByKey(id, next!)).not.toBe('denied');
      await push.unsubscribe(ref({ credential: 'fetches' }));
      expect(await push.noticeByKey(id, next!)).toBe('denied');
    });

    it("reads an app's `reminders: 2` alone as the old way of saying it fetches, and a later version as just a version", async () => {
      // The apps of 2026-11-10: version 1, fetching (contract PUSH_LEGACY_APP_FETCHES).
      expect(await subscribeRelay(relay('legacy'), 'lab', 2)).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // With appFetches beside it, `reminders` is only ever the version.
      expect(await subscribeRelay(relay('later'), 'lab', { reminders: 2, appFetches: false })).toBeNull();
      expect(await subscribeRelay(relay('none'), 'lab', { appFetches: false })).toBeNull();
      const entries = JSON.parse(await readFile(path.join(stateDir, 'push-subscriptions.json'), 'utf8')) as Array<{ relay: Record<string, unknown> }>;
      expect(entries.map((entry) => entry.relay)).toEqual([
        { endpoint: 'https://relay.example/v1/send', credential: 'legacy', reminders: 1, appFetches: true },
        { endpoint: 'https://relay.example/v1/send', credential: 'later', reminders: 2, appFetches: false },
        { endpoint: 'https://relay.example/v1/send', credential: 'none' },
      ]);
      await push.sendToAll(secretive, approval);
      const byCredential = Object.fromEntries(bodies().map((body) => [body.credential, body]));
      expect((byCredential.legacy!.reminder as Record<string, unknown>).appFetches).toBe(true);
      expect((byCredential.later!.reminder as Record<string, unknown>).appFetches).toBeUndefined();
      // No reminders: the plain text.
      expect(byCredential.none!.message).toBeDefined();
    });

    it('hands an app that answers from the notification an action key, apart from its notice key', async () => {
      process.env.AUTH_USERNAME = 'alice';
      const auth = await import('../src/auth/index.js');
      // An action key answers only while the login it was made with holds.
      const loginSession = auth.loginSessionIdForRequest({ socket: {}, headers: { authorization: `Bearer ${auth.issueSessionToken()}` } });
      delete process.env.AUTH_USERNAME;
      const subscribed = async (credential: string, fields: object) => {
        const result = await push.subscribe({ relay: relay(credential), ...fields }, { hostId: 'lab', loginSession });
        if ('invalid' in result) throw new Error(result.invalid);
        return result;
      };
      // Not without fetching: the action key goes beside a notice key only.
      expect((await subscribed('shows', { reminders: 1, appActs: true })).actionKey).toBeNull();
      expect((await subscribed('fetches', fetching)).actionKey).toBeNull();
      const { noticeKey, actionKey } = await subscribed('acts', { ...fetching, appActs: true });
      expect(actionKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(actionKey).not.toBe(noticeKey);
      const answering = { sessionId: 'session-7f3a', promptId: 'pane:abc', actions: ['allow', 'deny'] as const };
      await push.sendToAll(secretive, { ...approval, answering: { ...answering, actions: [...answering.actions] }, detail: 'Bash\nrm -rf build' });
      const id = (bodies().find((body) => body.credential === 'acts')!.reminder as { id: string }).id;
      // The notice lists its actions; the line about the prompt is only in the kept notice.
      expect(await push.noticeByKey(id, noticeKey!)).toMatchObject({ actions: ['allow', 'deny'], body: `${secretive.body}\nBash\nrm -rf build` });
      expect(JSON.stringify(bodies())).not.toContain('rm -rf');
      // Each key does its own job only.
      expect(await push.noticeForActionKey(id, actionKey!)).toMatchObject({ kind: 'approval' });
      expect(await push.noticeForActionKey(id, noticeKey!)).toBe('denied');
      expect(await push.noticeByKey(id, actionKey!)).toBe('denied');
      const stored = await readFile(path.join(stateDir, 'push-subscriptions.json'), 'utf8');
      expect(stored).not.toContain(actionKey!);
      await push.unsubscribe(ref({ credential: 'acts' }));
      expect(await push.noticeForActionKey(id, actionKey!)).toBe('denied');
    });

    describe('an action key ends with its login', () => {
      let auth: typeof import('../src/auth/index.js');
      let pairing: typeof import('../src/auth/pairing.js');
      const loginOf = (token: string) => auth.loginSessionIdForRequest({ socket: {}, headers: { authorization: `Bearer ${token}` } })!;
      const DAY = 24 * 60 * 60_000;
      beforeEach(async () => {
        process.env.AUTH_USERNAME = 'alice';
        auth = await import('../src/auth/index.js');
        pairing = await import('../src/auth/pairing.js');
      });
      afterEach(() => {
        vi.useRealTimers();
        delete process.env.AUTH_USERNAME;
      });
      const subscribeActing = async (credential: string, loginSession: string | null) => {
        const result = await push.subscribe({ relay: relay(credential), ...fetching, appActs: true }, { hostId: 'lab', loginSession });
        if ('invalid' in result) throw new Error(result.invalid);
        return result as { noticeKey: string; actionKey: string };
      };
      const stored = async () => JSON.parse(await readFile(path.join(stateDir, 'push-subscriptions.json'), 'utf8')) as Array<{ relay: { credential: string }; noticeKeyHash?: string; actionKeyHash?: string }>;

      it('checked on every use: a login gone without the news reaching push answers nothing', async () => {
        const phone = auth.issueSessionToken();
        const { actionKey } = await subscribeActing('phone', loginOf(phone));
        const id = (await import('../src/push/notices.js')).keepNotice(secretive, 'session.approval');
        expect(await push.noticeForActionKey(id, actionKey)).toMatchObject({ kind: 'approval' });
        // A login this host no longer holds, whose end push never heard of
        // (a listener that failed, a run that stopped first).
        const { actionKey: stale } = await subscribeActing('stale', 'f'.repeat(64));
        expect(await push.noticeForActionKey(id, stale)).toBe('denied');
        // Nor one made without a login (none to check it by).
        const { actionKey: orphan } = await subscribeActing('nobody', null);
        expect(await push.noticeForActionKey(id, orphan)).toBe('denied');
      });

      it('a code taken back (revokePairing) drops the subscription, notice key and all', async () => {
        const code = pairing.issuePairingCode(undefined, 'remote');
        const phone = auth.redeemPairingCode(code, 'iPhone')!;
        await subscribeActing('phone', loginOf(phone));
        auth.revokePairing(code);
        await vi.waitFor(async () => expect(await stored()).toEqual([]));
      });

      it('a login that lapsed keeps its notices readable, but its action key goes', async () => {
        vi.useFakeTimers({ now: new Date('2026-11-01T00:00:00Z'), toFake: ['Date'] });
        const phone = auth.issueSessionToken();
        const { noticeKey, actionKey } = await subscribeActing('phone', loginOf(phone));
        vi.setSystemTime(Date.now() + 31 * DAY);
        auth.sweepExpiredLogins();
        await vi.waitFor(async () => expect((await stored())[0]!.actionKeyHash).toBeUndefined());
        const id = (await import('../src/push/notices.js')).keepNotice(secretive, 'session.approval');
        expect(await push.noticeByKey(id, noticeKey)).toMatchObject({ kind: 'approval' });
        expect(await push.noticeForActionKey(id, actionKey)).toBe('denied');
      });

      it('at startup, action keys whose login no longer holds are dropped', async () => {
        const live = auth.issueSessionToken();
        const gone = auth.issueSessionToken();
        await subscribeActing('live', loginOf(live));
        await subscribeActing('gone', loginOf(gone));
        const goneId = loginOf(gone);
        // Ended while push wasn't listening (an earlier run's listener failed).
        auth.revokeToken(gone);
        await vi.waitFor(async () => expect((await stored()).map((entry) => entry.relay.credential)).toEqual(['live']));
        await subscribeActing('gone', goneId);
        expect(await push.reconcileLogins(auth.isLoginSessionLive)).toBe(1);
        const byCredential = Object.fromEntries((await stored()).map((entry) => [entry.relay.credential, entry]));
        expect(byCredential.live!.actionKeyHash).toBeDefined();
        expect(byCredential.gone!.actionKeyHash).toBeUndefined();
        expect(byCredential.gone!.noticeKeyHash).toBeDefined();
      });
    });

    it('reads an entry stored with the old `reminders: 2` as fetching', async () => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path.join(stateDir, 'push-subscriptions.json'), JSON.stringify([
        { relay: { endpoint: 'https://relay.example/v1/send', credential: 'old', reminders: 2 }, createdAt: '2026-11-10T00:00:00.000Z' },
      ]));
      await push.sendToAll(secretive, approval);
      expect(bodies()[0]!.reminder).toMatchObject({ v: 1, appFetches: true });
    });

    it("reads no notice of a kind the key's device doesn't want told", async () => {
      const key = await subscribeRelay(relay('fetches'), 'lab', fetching);
      await push.preferences(ref({ credential: 'fetches' }), { level: 'needs_me' });
      const notices = await import('../src/push/notices.js');
      const finished = notices.keepNotice(secretive, 'session.finished');
      const waiting = notices.keepNotice(secretive, 'session.approval');
      expect(await push.noticeByKey(finished, key!)).toBeNull();
      expect(await push.noticeByKey(waiting, key!)).toMatchObject({ kind: 'approval' });
      await push.preferences(ref({ credential: 'fetches' }), { level: 'off' });
      expect(await push.noticeByKey(waiting, key!)).toBeNull();
    });

    it('drops the subscriptions made with a login when that login is revoked, notice keys and all', async () => {
      process.env.AUTH_USERNAME = 'alice';
      try {
        // The same module graph as push/index.ts's (vi.resetModules above).
        const auth = await import('../src/auth/index.js');
        const loginOf = (token: string) => auth.loginSessionIdForRequest({ socket: {}, headers: { authorization: `Bearer ${token}` } });
        const phone = auth.issueSessionToken();
        const tablet = auth.issueSessionToken();
        const laptop = auth.issueSessionToken();
        const subscribeAs = async (token: string, credential: string) => {
          const result = await push.subscribe({ relay: relay(credential), ...fetching }, { hostId: 'lab', loginSession: loginOf(token) });
          return 'noticeKey' in result ? result.noticeKey! : '';
        };
        const phoneKey = await subscribeAs(phone, 'phone');
        const tabletKey = await subscribeAs(tablet, 'tablet');
        const laptopKey = await subscribeAs(laptop, 'laptop');
        const id = (await import('../src/push/notices.js')).keepNotice(secretive, 'session.approval');
        const credentials = async () => (JSON.parse(await readFile(path.join(stateDir, 'push-subscriptions.json'), 'utf8')) as Array<{ relay: { credential: string }; loginSession?: string }>)
          .map((entry) => entry.relay.credential);

        // Taken back from the login list (routes/auth.ts).
        expect(auth.revokeLoginSession(loginOf(phone)!, { username: 'alice', localOnly: false })).toBe(true);
        await vi.waitFor(async () => expect(await credentials()).toEqual(['tablet', 'laptop']));
        expect(await push.noticeByKey(id, phoneKey)).toBe('denied');
        // Signed out on the device itself.
        const tabletLogin = loginOf(tablet)!;
        auth.revokeToken(tablet);
        await vi.waitFor(async () => expect(await credentials()).toEqual(['laptop']));
        expect(await push.noticeByKey(id, tabletKey)).toBe('denied');
        expect(await push.noticeByKey(id, laptopKey)).toMatchObject({ kind: 'approval' });
        // The same revocation again finds nothing more to drop.
        await push.forgetLoginSession(tabletLogin);
        expect(await credentials()).toEqual(['laptop']);
      } finally {
        delete process.env.AUTH_USERNAME;
      }
    });

    it('keeps a notice a day, then forgets it', async () => {
      const notices = await import('../src/push/notices.js');
      const id = notices.keepNotice(message, 'session.finished', undefined, 1_000);
      expect(notices.getNotice(id, 1_000 + 23 * 60 * 60_000)?.body).toBe(message.body);
      expect(notices.getNotice(id, 1_000 + 24 * 60 * 60_000)).toBeNull();
    });
  });

  describe('what each device wants to be told', () => {
    const sentTo = () => sendNotification.mock.calls.map(([sub]) => (sub as { endpoint: string }).endpoint);

    beforeEach(() => {
      sendNotification.mockResolvedValue(undefined);
    });

    it('gives a subscription without preferences everything, and keeps them through subscribing again', async () => {
      await push.subscribe(subscription('https://push.example/a'));
      expect(await push.preferences(ref({ endpoint: 'https://push.example/a' }))).toEqual({ level: 'all', finishedMinMinutes: 0 });
      expect(await push.preferences(ref({ endpoint: 'https://push.example/a' }), { level: 'needs_me' })).toEqual({ level: 'needs_me', finishedMinMinutes: 0 });
      await push.subscribe(subscription('https://push.example/a'));
      expect(await push.preferences(ref({ endpoint: 'https://push.example/a' }))).toEqual({ level: 'needs_me', finishedMinMinutes: 0 });
      expect(await push.preferences(ref({ endpoint: 'https://push.example/none' }))).toBeNull();
      expect(await push.preferences(ref({ credential: 'none' }))).toBeNull();
    });

    // ADR 0125 (Q-T1362): 全部 takes what needs you and what is done, 只有需要我的 only what needs you; fyi is never pushed.
    it('sends each tier only to the devices whose level takes it, and nothing of fyi', async () => {
      await push.subscribe(subscription('https://push.example/all'));
      await push.subscribe(subscription('https://push.example/needs'));
      await push.subscribe(subscription('https://push.example/off'));
      await push.preferences(ref({ endpoint: 'https://push.example/needs' }), { level: 'needs_me' });
      await push.preferences(ref({ endpoint: 'https://push.example/off' }), { level: 'off' });

      for (const event of ['session.finished', 'ledger.done', 'app_preview.ready', 'delegation.delivered'] as const) {
        sendNotification.mockClear();
        await push.sendToAll(message, { event });
        expect(sentTo()).toEqual(['https://push.example/all']);
      }
      for (const event of ['session.approval', 'session.stalled', 'ledger.ask', 'continuity.needs_you', 'device.added'] as const) {
        sendNotification.mockClear();
        await push.sendToAll(message, { event });
        expect(sentTo().sort()).toEqual(['https://push.example/all', 'https://push.example/needs']);
      }
      for (const event of ['host_status.alert', 'host_maintenance.security', 'delegation.progress', 'continuity.progress'] as const) {
        sendNotification.mockClear();
        await push.sendToAll(message, { event });
        expect(sentTo()).toEqual([]);
      }
    });

    it('tells something done only for a turn as long as the device asked for, or of unknown length', async () => {
      await push.subscribe(subscription('https://push.example/a'));
      await push.preferences(ref({ endpoint: 'https://push.example/a' }), { finishedMinMinutes: 3 });
      await push.sendToAll(message, { event: 'session.finished', turnMs: 2 * 60_000 });
      expect(sendNotification).not.toHaveBeenCalled();
      await push.sendToAll(message, { event: 'session.finished', turnMs: 3 * 60_000 });
      await push.sendToAll(message, { event: 'session.finished', turnMs: null });
      // Only what's done waits on the length.
      await push.sendToAll(message, { event: 'session.approval', turnMs: 1 });
      expect(sendNotification).toHaveBeenCalledTimes(3);
    });

    it('sends nothing about a session a screen is showing, until that report lapses', async () => {
      const { notePresence } = push;
      await push.subscribe(subscription('https://push.example/a'));
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        notePresence('viewer-one', 's1');
        await push.sendToAll(message, { event: 'session.approval', sessionId: 's1' });
        await push.sendToAll(message, { event: 'session.approval', sessionId: 's2' });
        expect(sendNotification).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + 61_000);
        await push.sendToAll(message, { event: 'session.approval', sessionId: 's1' });
        expect(sendNotification).toHaveBeenCalledTimes(2);
        notePresence('viewer-one', 's1');
        notePresence('viewer-one', null);
        await push.sendToAll(message, { event: 'session.approval', sessionId: 's1' });
        expect(sendNotification).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
