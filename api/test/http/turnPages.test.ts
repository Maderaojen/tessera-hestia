import { describe, expect, it } from 'vitest';
import type { ConversationDetail } from '../../src/contract/sessions.js';
import { turnPage } from '../../src/http/turnPages.js';

const detail = { id: 'c', turns: Array.from({ length: 10 }, (_, i) => ({ index: i + 1 })) } as unknown as ConversationDetail;
const indexes = (page: ConversationDetail) => page.turns.map((turn) => turn.index);

describe('turnPage', () => {
  it('sends every turn when no page is asked for', () => {
    expect(turnPage(detail, {})).toBe(detail);
  });

  it('sends the last turns, from a turn on, or a page before one, saying how many came before', () => {
    expect([indexes(turnPage(detail, { last: '3' })), turnPage(detail, { last: '3' }).olderTurns]).toEqual([[8, 9, 10], 7]);
    expect([indexes(turnPage(detail, { from: '9' })), turnPage(detail, { from: '9' }).olderTurns]).toEqual([[9, 10], 8]);
    expect([indexes(turnPage(detail, { before: '8', limit: '4' })), turnPage(detail, { before: '8', limit: '4' }).olderTurns]).toEqual([[4, 5, 6, 7], 3]);
    expect(turnPage(detail, { before: '3', limit: '50' }).olderTurns).toBe(0);
    expect(indexes(turnPage(detail, { last: '50' }))).toHaveLength(10);
    expect(indexes(turnPage(detail, { from: '99' }))).toEqual([]);
  });
});
