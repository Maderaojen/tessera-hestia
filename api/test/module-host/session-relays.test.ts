import { describe, expect, it } from 'vitest';
import { addSessionRelay, onRelaySettled, relayToSession } from '../../src/module-host/session-relays.js';
import type { ModuleRelaySettled, ModuleSessionRelay } from '../../src/module-host/types.js';

// Hestia's own words to a session (ModuleHost.sessions.relay, ADR 0107):
// handed to the module that keeps the queue (session-mention), refused
// when none does, and how each ended told to every listener.

describe('the queue of Hestia\'s words to sessions', () => {
  it('refuses while no module keeps it, then queues through the one that does and tells how each ended', async () => {
    expect(await relayToSession('s1', 'hi', { from: 'hestia', tag: 't' })).toEqual({ ok: false, code: 'relay_unavailable' });
    let settle: (settled: ModuleRelaySettled) => void = () => {};
    const asked: unknown[] = [];
    const relay: ModuleSessionRelay = {
      relay: async (input) => { asked.push(input); return { ok: true, id: 'm1' }; },
      onSettled: (listener) => { settle = listener; },
    };
    const remove = addSessionRelay(relay);
    const heard: ModuleRelaySettled[] = [];
    const stop = onRelaySettled((settled) => heard.push(settled));
    expect(await relayToSession('s1', 'hi', { from: 'hestia', tag: 'ledger.worktree:p1:t1', endedAfterMs: 1000 })).toEqual({ ok: true, id: 'm1' });
    expect(asked).toEqual([{ to: 's1', text: 'hi', from: 'hestia', tag: 'ledger.worktree:p1:t1', endedAfterMs: 1000 }]);
    settle({ id: 'm1', tag: 'ledger.worktree:p1:t1', to: 's1', outcome: 'dropped', reason: 'ended' });
    expect(heard).toEqual([{ id: 'm1', tag: 'ledger.worktree:p1:t1', to: 's1', outcome: 'dropped', reason: 'ended' }]);
    stop();
    remove();
    expect(await relayToSession('s1', 'hi', { from: 'hestia', tag: 't' })).toEqual({ ok: false, code: 'relay_unavailable' });
  });
});
