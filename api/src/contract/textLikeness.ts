// How alike two short texts are, plain text, no model: each is cut into
// what it says — its Latin words and numbers, its CJK text as runs of two
// characters (one character alone stays one) — punctuation, spaces and case
// left out; the likeness is the share of those they have in common (Dice:
// twice the shared over both counts), from 0 (nothing) to 1 (the same).
// One rule for every module that finds the like of a title: the ledger's
// tickets and goals and the project
// lineage's lines (ADR 0130). Imports nothing.

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** What a text says, as a set of its words and two-character runs. */
export function titleParts(title: string): Set<string> {
  const parts = new Set<string>();
  const text = title.normalize('NFKC').toLowerCase();
  for (const run of text.match(/[\p{L}\p{N}]+/gu) ?? []) {
    let word = '';
    let han = '';
    const endHan = () => {
      if (han.length === 1) parts.add(han);
      for (let i = 0; i + 1 < han.length; i++) parts.add(han.slice(i, i + 2));
      han = '';
    };
    for (const char of run) {
      if (CJK.test(char)) {
        if (word) { parts.add(word); word = ''; }
        han += char;
      } else {
        endHan();
        word += char;
      }
    }
    endHan();
    if (word) parts.add(word);
  }
  return parts;
}

/** Dice of two sets of parts: 0 when either says nothing. */
export function partsLikeness(one: ReadonlySet<string>, two: ReadonlySet<string>): number {
  if (one.size === 0 || two.size === 0) return 0;
  let shared = 0;
  for (const part of one) if (two.has(part)) shared += 1;
  return (2 * shared) / (one.size + two.size);
}

/** 0 to 1: how much of what the two texts say they share. */
export function textLikeness(a: string, b: string): number {
  return partsLikeness(titleParts(a), titleParts(b));
}
