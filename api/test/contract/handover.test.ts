import { describe, expect, it } from 'vitest';
import { HANDOVER_CHOICE, parseHandover } from '../../src/contract/handover.js';

describe('a handover choice (ADR 0107)', () => {
  it('reads auto as Claude, auto:<provider> as that CLI, anything else as a launch profile', () => {
    expect(parseHandover('auto')).toEqual({ kind: 'auto', provider: 'claude' });
    expect(parseHandover('auto:codex')).toEqual({ kind: 'auto', provider: 'codex' });
    expect(parseHandover('claude-work')).toEqual({ kind: 'profile', id: 'claude-work' });
  });

  it('takes only a short id-like word', () => {
    expect(HANDOVER_CHOICE.test('auto:codex')).toBe(true);
    expect(HANDOVER_CHOICE.test(':auto')).toBe(false);
    expect(HANDOVER_CHOICE.test('a b')).toBe(false);
  });
});
