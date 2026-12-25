import { describe, expect, it } from 'vitest';
import { cutEnd, cutMiddle, cutStart, cutStartTogether, joinedUserText, turnTextsOf, userTextsOf } from '../../src/contract/turnPrompt.js';

// One turn as text for an LLM, shared by the conversation recap and the project lineage.
const turn = {
  user: { text: '先做 A', at: null },
  followUps: [{ text: '', at: null }, { text: '還有 B', at: null }],
  assistant: { text: '好' },
};

describe('turnPrompt', () => {
  it('reads a turn\'s words: the first message, its follow-ups in order, the reply', () => {
    expect(userTextsOf(turn)).toEqual(['先做 A', '', '還有 B']);
    expect(userTextsOf({ user: { text: 'x' }, assistant: { text: '' } })).toEqual(['x']);
    expect(turnTextsOf(turn)).toEqual({ user: '先做 A', followUps: ['', '還有 B'], assistant: '好' });
  });

  it('joins what the user said with a line between, empty messages left out', () => {
    expect(joinedUserText(userTextsOf(turn))).toBe('先做 A\n還有 B');
    expect(joinedUserText(['', '只有追問'])).toBe('只有追問');
    expect(joinedUserText([])).toBe('');
  });

  it('keeps a text that fits whole', () => {
    expect(cutStart('abc', 3, '…')).toBe('abc');
    expect(cutEnd('abc', 3, '…')).toBe('abc');
    expect(cutMiddle('abc', 3, '…')).toBe('abc');
  });

  it('cuts by characters, not UTF-16 units', () => {
    expect(cutStart('😀😀😀', 2, '[略]')).toBe('😀😀[略]');
    expect(cutEnd('一二三四', 2, '[略]')).toBe('[略]三四');
  });

  it('keeps the start and the end around a mark on its own line', () => {
    expect(cutMiddle('abcdefg', 4, '[略]')).toBe('ab\n[略]\nfg');
    expect(cutMiddle('abcdefg', 5, '[略]')).toBe('ab\n[略]\nefg');
  });

  it('cuts several texts together, the mark after the last one kept', () => {
    expect(cutStartTogether(['ab', 'cd'], 4, '…')).toEqual(['ab', 'cd']);
    expect(cutStartTogether(['ab', 'cdef', 'gh'], 3, '…')).toEqual(['ab', 'c…']);
    expect(cutStartTogether(['ab', 'cd'], 2, '…')).toEqual(['ab…']);
    expect(cutStartTogether(['ab'], 0, '…')).toEqual(['…']);
    expect(cutStartTogether([], 3, '…')).toEqual([]);
  });
});
