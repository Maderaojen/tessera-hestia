import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createJournal, dayBefore, dayOf, isDay } from '../../../src/extensions/notice-log/journal.js';
import { createRecorder } from '../../../src/extensions/notice-log/record.js';
import type { ModuleSignal } from '../../../src/module-host/types.js';

// The notice log's files: a journal and findings a day, kept 14 days,
// each day capped in size; repeated readings kept once.

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'hestia-notice-log-'));
const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);

const sendSignal = (text: string): ModuleSignal => ({
  type: 'send', stage: 'sent', at: new Date().toISOString(), sessionId: 's1', conversationId: 'c1', sentAt: '2026-12-14T00:00:00.000Z', text, bang: false, slash: false,
});

describe('the notice log journal', () => {
  it('names days by the local date', () => {
    expect(dayOf(local(2026, 12, 14, 23))).toBe('2026-12-14');
    expect(dayBefore('2026-12-01')).toBe('2026-11-30');
    expect(dayBefore('2026-12-14', 13)).toBe('2026-12-01');
    expect(isDay('2026-12-14')).toBe(true);
    expect(isDay('2026-13-01')).toBe(false);
    expect(isDay('../x')).toBe(false);
  });

  it('writes a line a fact into the day\'s file, only for its owner, and reads it back', async () => {
    const dir = tmp();
    const journal = createJournal({ dir, now: () => local(2026, 12, 14) });
    await journal.append({ kind: 'signal', signal: sendSignal('hi') });
    const file = path.join(dir, 'journal', '2026-12-14.ndjson');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await journal.read('2026-12-14')).toEqual([{ ref: '2026-12-14.ndjson:1', entry: { kind: 'signal', signal: expect.objectContaining({ text: 'hi' }) } }]);
    expect(await journal.read('2026-12-13')).toEqual([]);
  });

  it('stops a day at its size with one capped line', async () => {
    const dir = tmp();
    const journal = createJournal({ dir, now: () => local(2026, 12, 14), tuning: { retentionDays: 14, journalDayMaxBytes: 400, findingsDayMaxBytes: 400 } });
    for (let i = 0; i < 20; i += 1) void journal.append({ kind: 'signal', signal: sendSignal(`message ${i}`) });
    await journal.flush();
    const lines = readFileSync(path.join(dir, 'journal', '2026-12-14.ndjson'), 'utf8').trim().split('\n');
    expect(lines.filter((one) => one.includes('"capped"'))).toHaveLength(1);
    expect(lines.length).toBeLessThan(20);
    expect((await journal.read('2026-12-14')).at(-1)!.entry.kind).toBe('capped');
  });

  it('keeps 14 days, today included, of both kinds of file', async () => {
    const dir = tmp();
    for (const sub of ['journal', 'findings']) {
      mkdirSync(path.join(dir, sub), { recursive: true });
      for (const day of ['2026-11-30', '2026-12-01', '2026-12-14']) writeFileSync(path.join(dir, sub, `${day}.ndjson`), '');
      writeFileSync(path.join(dir, sub, 'notes.txt'), '');
    }
    const journal = createJournal({ dir, now: () => local(2026, 12, 14) });
    expect(await journal.prune()).toBe(2);
    expect(readdirSync(path.join(dir, 'journal')).sort()).toEqual(['2026-12-01.ndjson', '2026-12-14.ndjson', 'notes.txt']);
  });

  it('keeps a reading the core repeats once, until it changes', async () => {
    const appended: unknown[] = [];
    const recorder = createRecorder({ append: async (entry) => { appended.push(entry); }, today: () => '2026-12-14' }, { textChars: 5 });
    const base = { at: '2026-12-14T00:00:00.000Z', sessionId: 's1', conversationId: 'c1' };
    const waiting: ModuleSignal = { ...base, type: 'interaction', kind: 'question', promptId: 'p1', unrecognized: false };
    const none: ModuleSignal = { ...base, type: 'interaction', kind: null, promptId: null, unrecognized: false };
    const sample: ModuleSignal = { ...waiting, unrecognized: true, promptId: 'pane-unrecognized:1', sample: 'Allow?' };
    for (const signal of [none, waiting, waiting, sample, sample, none, none, sample]) recorder.signal(signal);
    recorder.signal(sendSignal('a long message'));
    expect(appended.map((entry) => (entry as { signal: { kind?: string | null; sample?: string; text?: string } }).signal))
      .toEqual([
        expect.objectContaining({ kind: null }), expect.objectContaining({ kind: 'question' }), expect.objectContaining({ sample: 'Allow?' }),
        expect.objectContaining({ kind: null }), expect.objectContaining({ sample: 'Allow?' }), expect.objectContaining({ text: 'a lon' }),
      ]);
  });

  it('keeps the app\'s catalog when it changes, and once a day', async () => {
    const appended: { kind: string }[] = [];
    let day = '2026-12-14';
    const recorder = createRecorder({ append: async (entry) => { appended.push(entry); }, today: () => day });
    const at = '2026-12-14T00:00:00.000Z';
    recorder.catalog([{ id: 'chat.a', group: 'respond' }, { id: 'chat.b', group: 'delivery' }], at);
    recorder.catalog([{ id: 'chat.b', group: 'delivery' }, { id: 'chat.a', group: 'respond' }], at);
    expect(appended).toHaveLength(1);
    recorder.catalog([{ id: 'chat.a', group: 'respond' }], at);
    expect(appended).toHaveLength(2);
    day = '2026-12-15';
    recorder.catalog([{ id: 'chat.a', group: 'respond' }], at);
    expect(appended.map((entry) => entry.kind)).toEqual(['catalog', 'catalog', 'catalog']);
  });
});
