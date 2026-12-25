import { describe, expect, it } from 'vitest';
import { pullRequestContext, scanTextRefs, sessionRefText } from '../../src/contract/index.js';

// The one reading of `#28`, `PR #494` and `Q-T128` in free text: what each is, and what stays plain text so
// nothing is ever linked wrong.
const kinds = (text: string, context?: string) => scanTextRefs(text, context).map((ref) => `${ref.kind}:${ref.text}:${ref.n}${ref.explicit ? '' : '?'}`);

describe('scanTextRefs', () => {
  it('reads a session said to be one, a pull request and a ticket, keeping each as written', () => {
    expect(kinds('我在工作階段 #28 查過，修在 PR #494，對應 Q-T1127。')).toEqual(['session:#28:28', 'pr:PR #494:494', 'ticket:Q-T1127:1127']);
    expect(kinds('對話 #3 and session #4')).toEqual(['session:#3:3', 'session:#4:4']);
    expect(kinds('pull request #12, MR #7, Maderaojen/tessera-hestia#494')).toEqual(['pr:pull request #12:12', 'pr:MR #7:7', 'pr:Maderaojen/tessera-hestia#494:494']);
  });

  it('gives where each is, so a copy gives back the very text', () => {
    const text = '看 PR #494 和 #28';
    for (const ref of scanTextRefs(text)) expect(text.slice(ref.start, ref.end)).toBe(ref.text);
  });

  it('reads a bare #28 as a session to check, unless the text speaks of pull requests', () => {
    expect(kinds('請 #12 接著跑。')).toEqual(['session:#12:12?']);
    expect(kinds('PR #494 合併了，#12 也是')).toEqual(['pr:PR #494:494']);
    expect(kinds('#12 也是', 'PR #494 合併了\n\n#12 也是')).toEqual([]);
    expect(kinds('see https://github.com/o/r/pull/5 and #5')).toEqual([]);
  });

  it('leaves anything else with a # as text', () => {
    expect(kinds('abc#12 &#12; /page#12 #2a2a2a #28-30 #1.5 #0 a.com/page#3 x-#4')).toEqual([]);
    expect(kinds('AQ-T12 Q-T12a q-t12')).toEqual([]);
  });

});

describe('pullRequestContext / sessionRefText', () => {
  it('tells a text that speaks of pull requests', () => {
    expect(pullRequestContext('開了 PR')).toBe(true);
    expect(pullRequestContext('PRs are open')).toBe(true);
    expect(pullRequestContext('APRIL #3')).toBe(false);
  });

  it('writes a session as stored text has it', () => {
    expect(sessionRefText(28)).toBe('#28');
  });
});
