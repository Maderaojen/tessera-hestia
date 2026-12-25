import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../../src/auth/index.js';
import { createSessionMentionModule } from '../../../src/extensions/session-mention/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { emptyRelayState, type RelayState } from '../../../src/extensions/session-mention/service.js';
import { createApp } from '../../../src/server.js';

// The routes: an `@` card's words are for
// the user's own login, a message may come from a CLI's tool token too, and
// the errors carry their codes.

const TOOL_TOKEN = 'tool-token-for-tests';
const SESSIONS: Record<string, { id: string; name: string; project: string }> = {
  a: { id: 'a', name: 'A', project: 'P' },
  b: { id: 'b', name: 'B', project: 'P' },
};
let state: RelayState;
let login: string;

function app() {
  const module = createSessionMentionModule(createModuleHost(), {
    load: async () => structuredClone(state),
    save: async (next) => { state = structuredClone(next); },
    session: async (id) => SESSIONS[id] ?? null,
    writeMessage: async (id) => `/tmp/${id}.md`,
    notifyLimit: () => {},
  });
  return createApp({ modules: [module] });
}

beforeEach(() => {
  state = emptyRelayState();
  login = `Bearer ${auth.issueSessionToken()}`;
  auth.__setLocalToolTokenForTests(TOOL_TOKEN);
});
afterEach(() => {
  auth.__setLocalToolTokenForTests(null);
  vi.clearAllMocks();
});

describe('session-mention routes', () => {
  it("gives an @ card's words to the user's login, not to a CLI's token", async () => {
    const body = { fromSessionId: 'a', toSessionId: 'b', mode: 'look' };
    const res = await request(app()).post('/api/session-mention/mention').set('Authorization', login).send(body);
    expect(res.status).toBe(200);
    expect(res.body.inline).toContain('`b`');
    const tool = await request(app()).post('/api/session-mention/mention').set('X-Hestia-Token', TOOL_TOKEN).send(body);
    expect(tool.status).not.toBe(200);
  });

  it("queues a CLI's message, and says why one can't go", async () => {
    const ok = await request(app()).post('/api/session-mention/messages').set('X-Hestia-Token', TOOL_TOKEN).send({ fromSessionId: 'a', toSessionId: 'b', text: 'hi' });
    expect(ok.status).toBe(202);
    expect(state.messages).toHaveLength(1);
    // Sent again (`agent tell` run again after a time out, ADR 0123): the one queued, `already`.
    const again = await request(app()).post('/api/session-mention/messages').set('X-Hestia-Token', TOOL_TOKEN).send({ fromSessionId: 'a', toSessionId: 'b', text: 'hi' });
    expect(again.status).toBe(202);
    expect(again.body).toEqual({ id: ok.body.id, queued: true, already: true });
    expect(state.messages).toHaveLength(1);
    const missing = await request(app()).post('/api/session-mention/messages').set('X-Hestia-Token', TOOL_TOKEN).send({ fromSessionId: 'a', toSessionId: 'nobody', text: 'hi' });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('relay_target_not_found');
    const bad = await request(app()).post('/api/session-mention/messages').set('X-Hestia-Token', TOOL_TOKEN).send({ fromSessionId: 'a' });
    expect(bad.body.code).toBe('invalid_request');
  });
});
