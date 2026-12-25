import { describe, expect, it } from 'vitest';
import { archiveTurns, dedupeTurnsAcrossRecords, parseArchiveLine, parseArchiveText, withoutLegacyPrefix } from '../../src/contract/dialogueArchive.js';

const turn = (index: number, at: string | null, text: string) => ({ index, user: { text, at }, assistant: { text: 'ok', at } });

describe('dialogue archive rows', () => {
  it('reads version 1 and 2 rows alike and counts what is not a turn', () => {
    const text = [
      JSON.stringify({ ...turn(2, '2026-10-01T00:00:00Z', 'second'), sessionId: 's', tmuxName: 'fabrica-s' }),
      '',
      JSON.stringify({ ...turn(1, '2026-09-30T00:00:00Z', 'first'), archiveVersion: 2, host: 'quasar', projectId: 'p' }),
      '{"index": 3',
      JSON.stringify({ index: 4, user: { text: 'no reply' } }),
      '[1]',
    ].join('\n');
    const { rows, malformed } = parseArchiveText(text);
    expect(malformed).toBe(3);
    expect(archiveTurns(rows).map((one) => [one.index, one.user.text])).toEqual([[1, 'first'], [2, 'second']]);
  });

  it('tells malformed JSON from a value that is not an object', () => {
    expect(parseArchiveLine('{')).toEqual({ ok: false, problem: 'malformed_json' });
    expect(parseArchiveLine('[]')).toEqual({ ok: false, problem: 'not_object' });
    expect(parseArchiveLine('{"index":1}')).toEqual({ ok: true, row: { index: 1 } });
  });

  it("takes the oldest records' prefix off a name", () => {
    expect(withoutLegacyPrefix('fabrica-be29451c')).toBe('be29451c');
    expect(withoutLegacyPrefix('hestia-be29451c')).toBe('hestia-be29451c');
  });

  it('gives a turn kept in two records once, to the record that started first', () => {
    const later = { id: 'later', turns: [turn(1, '2026-10-02T00:00:00Z', 'b'), turn(2, '2026-10-03T00:00:00Z', 'c')] };
    const earlier = { id: 'earlier', turns: [turn(1, '2026-10-01T00:00:00Z', 'a'), turn(2, '2026-10-02T00:00:00Z', 'b')] };
    const copy = { id: 'copy', turns: [turn(1, '2026-10-01T00:00:00Z', 'a')] };
    const { records, dropped } = dedupeTurnsAcrossRecords([later, earlier, copy]);
    expect(records.map((one) => [one.id, one.turns.map((each) => each.user.text)])).toEqual([['earlier', ['a', 'b']], ['later', ['c']]]);
    expect(dropped).toBe(2);
  });
});
