import { describe, expect, it } from 'vitest';
import type { PreviewRecord } from '../../../src/contract/appPreviews.js';
import { watchReadyPreviews } from '../../../src/extensions/app-previews/ready.js';
import type { PreviewStore } from '../../../src/extensions/app-previews/store.js';

// A new preview pushed as it lands: what is there at the first read only
// remembered, each new build pushed once, its tap opening the app at it —
// as its ticket's conversation's when that is known, else to every device
// (no ticket, none known, or no ledger on the host).

const record = (id: string, builtAt: string, label = `工單 ${id}`, ticket: string | undefined = `t-${id}`) => ({ id, builtAt, label, ticket }) as PreviewRecord;

function setup(withLedger = true) {
  let records: PreviewRecord[] = [];
  let failing = false;
  const store: PreviewStore = {
    list: async () => { if (failing) throw new Error('unreadable'); return records; },
    file: async () => null,
    markSeen: async () => ({ ok: false, why: 'none' }),
    relocate: async () => 0,
  };
  const sent: { url: string; body: string; tag: string; event: string; sessionId?: string }[] = [];
  const sessions: Record<string, string> = { 't-a': 's-a', 't-b': 's-b' };
  const watch = watchReadyPreviews(store, { send: async (message, notice) => { sent.push({ url: message.url, body: message.body, tag: message.tag, event: notice.event, sessionId: notice.sessionId }); } }, withLedger ? async (ticket) => sessions[ticket] ?? null : undefined);
  return { watch, sent, set: (next: PreviewRecord[]) => { records = next; }, fail: (on: boolean) => { failing = on; } };
}

describe('app previews: a new one pushed', () => {
  it('remembers what is there at first, then pushes each new build once, opening the app at it', async () => {
    const { watch, sent, set, fail } = setup();
    set([record('a', '2026-11-19T01:00:00Z')]);
    expect(await watch.check()).toEqual([]);
    set([record('b', '2026-11-19T02:00:00Z', '登入畫面'), record('a', '2026-11-19T01:00:00Z')]);
    expect((await watch.check()).map((one) => one.id)).toEqual(['b']);
    expect(sent).toEqual([{ url: '/app-previews/b', body: expect.stringContaining('登入畫面'), tag: 'app-preview:b', event: 'app_preview.ready', sessionId: 's-b' }]);
    expect(await watch.check()).toEqual([]);
    // The same preview built again is new; a read that fails changes nothing.
    fail(true);
    expect(await watch.check()).toEqual([]);
    fail(false);
    set([record('a', '2026-11-19T03:00:00Z')]);
    expect((await watch.check()).map((one) => one.builtAt)).toEqual(['2026-11-19T03:00:00Z']);
    expect(sent).toHaveLength(2);
  });

  it('pushes as its ticket\'s conversation\'s when known; no ticket, or none known for it, goes to every device', async () => {
    const { watch, sent, set } = setup();
    set([]);
    await watch.check();
    set([record('c', '2026-11-19T02:00:00Z', 'c', undefined), record('d', '2026-11-19T02:00:00Z', 'd', 't-unknown'), record('a', '2026-11-19T02:00:00Z')]);
    expect((await watch.check()).map((one) => one.id)).toEqual(['c', 'd', 'a']);
    expect(sent.map((one) => [one.tag, one.sessionId])).toEqual([['app-preview:c', undefined], ['app-preview:d', undefined], ['app-preview:a', 's-a']]);
  });

  it('still pushes every new preview on a host without the ledger', async () => {
    const { watch, sent, set } = setup(false);
    set([]);
    await watch.check();
    set([record('a', '2026-11-19T02:00:00Z')]);
    await watch.check();
    expect(sent.map((one) => [one.tag, one.sessionId])).toEqual([['app-preview:a', undefined]]);
  });
});
