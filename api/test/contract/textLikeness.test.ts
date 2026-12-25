import { describe, expect, it } from 'vitest';
import { partsLikeness, textLikeness, titleParts } from '../../src/contract/textLikeness.js';

// The one rule for how alike two titles are (ledger tickets and goals, the project lineage's lines; ADR 0130).
describe('textLikeness', () => {
  it('cuts CJK into two-character runs and Latin into words, case and punctuation left out', () => {
    expect([...titleParts('便箋退場！PR Flow')].sort()).toEqual(['flow', 'pr', '便箋', '箋退', '退場'].sort());
    expect([...titleParts('字')]).toEqual(['字']);
  });

  it('is 1 for the same text, 0 for nothing shared or nothing said', () => {
    expect(textLikeness('讓需求清單退場', '讓需求清單退場')).toBe(1);
    expect(textLikeness('便箋', '工單')).toBe(0);
    expect(textLikeness('', '工單')).toBe(0);
    expect(partsLikeness(new Set(), new Set(['a']))).toBe(0);
    expect(textLikeness('便箋整個收掉', '便箋收掉')).toBe(0.5);
  });
});
