import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Who a session event says did it: the hestia command only by its own
// token, never a login that happens to be named `cli`.

const recorded: Array<{ source: string; actor?: string }> = [];
vi.mock('../../src/records/session-events.js', () => ({ recordSessionEvent: vi.fn(async (event: { source: string; actor?: string }) => { recorded.push(event); }) }));

let auth: typeof import('../../src/auth/index.js');
let events: typeof import('../../src/routes/session-event.js');

beforeEach(async () => {
  vi.resetModules();
  recorded.length = 0;
  auth = await import('../../src/auth/index.js');
  process.env.AUTH_LOCAL_USERS = `cli=${auth.hashPassword('pw')}`;
  events = await import('../../src/routes/session-event.js');
  auth.__setLocalToolTokenForTests('tool-token');
});

afterEach(() => {
  delete process.env.AUTH_LOCAL_USERS;
  auth.__setLocalToolTokenForTests(null);
});

const local = (headers: Record<string, string>) => ({ socket: { remoteAddress: '127.0.0.1' }, headers }) as never;

describe('who a session event names', () => {
  it('the hestia command by its token', async () => {
    await events.recordRequestEvent(local({ 'x-hestia-token': 'tool-token' }), 's1', 'close', 'ok');
    expect(recorded[0]).toMatchObject({ source: 'cli' });
  });

  it('a local account named cli is a person signed in, not the command', async () => {
    const account = await auth.verifyCredentials('cli', 'pw');
    const token = auth.issueSessionToken(account!);
    await events.recordRequestEvent(local({ authorization: `Bearer ${token}` }), 's1', 'close', 'ok');
    expect(recorded[0]).toMatchObject({ source: 'app', actor: 'cli' });
  });
});
