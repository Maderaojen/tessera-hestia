import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripAnsi } from '../src/providers/pane-ansi.js';
import { claudeReplyDraft } from '../src/runtimes/claude-draft.js';
import { getRuntimeDriver } from '../src/runtimes/index.js';

// Real captures of Claude Code 2.1.312 replying in an isolated tmux
// (2026-10-28), one every ~150 ms: a Bash tool, then one long markdown
// text block. How each screen looks is in runtimes/claude-draft.ts.
const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'pane-scroll', 'claude-code');
const live = (size: '133x40' | '56x40', frame: number) =>
  stripAnsi(readFileSync(path.join(FIXTURES, `live-mixed-${size}.2.1.312`, `live-${String(frame).padStart(3, '0')}.txt`), 'utf8'));

describe("Claude Code's reply being written", () => {
  it('is what the claude-code runtime declares', () => {
    expect(getRuntimeDriver('claude-code')?.replyDraft).toBe(claudeReplyDraft);
  });

  it('is none while a tool runs: a spinner, a tip, a block with ⎿ rows (its ⏺ blinking or not)', () => {
    for (const frame of [10, 11, 12, 13, 14, 15, 16, 17]) expect(claudeReplyDraft(live('133x40', frame)), `frame ${frame}`).toBeNull();
    for (const frame of [12, 20]) expect(claudeReplyDraft(live('56x40', frame)), `56 cols, frame ${frame}`).toBeNull();
  });

  it('is the text block from its ⏺ while its start is on screen, rendered, without the tool summary above', () => {
    const draft = claudeReplyDraft(live('133x40', 18));
    expect(draft?.partial).toBe(false);
    expect(draft?.text.split('\n')[0]).toBe('示範輸出');
    expect(draft?.text).toContain('工具執行結果');
    expect(draft?.text).not.toContain('Listed 1 directory');
    expect(draft?.text).not.toContain('⏺');
  });

  it('grows as it is written', () => {
    const early = claudeReplyDraft(live('133x40', 18))!.text;
    const later = claudeReplyDraft(live('133x40', 19))!.text;
    expect(later.startsWith(early.slice(0, 40))).toBe(true);
    expect(later.length).toBeGreaterThan(early.length);
    expect(later).toContain('│ 編號 │ 平方 │ 立方 │');
  });

  it('is the rows on screen, said to be partial, once its start is pushed off the top', () => {
    const draft = claudeReplyDraft(live('133x40', 30));
    expect(draft?.partial).toBe(true);
    expect(draft?.text).toContain('def is_prime(num):');
    // Code keeps its own indentation, less the block's two spaces.
    expect(draft?.text).toContain('\n    seq = []');
    expect(claudeReplyDraft(live('56x40', 34))?.text).toContain('總結');
  });

  it('is none once the turn is done (a "✻ … done" row above the box)', () => {
    expect(claudeReplyDraft(live('133x40', 35))).toBeNull();
  });

  // A real pane (100×40, 2026-10-29) with the user's own status line, and
  // Claude's notice row above the box saying tmux's focus-events are off.
  describe('in a pane with a notice above the box and a custom status line', () => {
    const real = (name: string) => readFileSync(path.join(import.meta.dirname, 'fixtures', 'reply-draft', `claude.${name}.100x40.2.1.312.txt`), 'utf8');

    it('never takes the notice for reply', () => {
      expect(real('first-block')).toContain('tmux focus-events off');
      const draft = claudeReplyDraft(real('first-block'));
      expect(draft).toEqual({ text: expect.stringMatching(/^現在是 2026 年/), partial: false });
      expect(draft?.text).not.toContain('focus-events');
    });

    it('reads the block from its ⏺ row down, without the footer saying esc to interrupt', () => {
      expect(real('second-block-long')).not.toContain('esc to');
      const draft = claudeReplyDraft(real('second-block-long'));
      expect(draft?.partial).toBe(false);
      expect(draft?.text).toMatch(/^現在是 2026 年/);
      expect(draft?.text).toContain('總結');
      expect(draft?.text).not.toContain('focus-events');
      expect(draft?.text).not.toContain('Ran 2 shell commands');
    });

    // A message sent mid-reply waits under the reply ("❯ …", its further
    // lines indented, a blank row between two), with "ctrl+x ctrl+s to
    // send now" under the last: it isn't the reply, and doesn't hide it.
    it('reads the reply above messages waiting in the queue', () => {
      const one = claudeReplyDraft(real('one-queued'));
      expect(one?.text).toContain('下午比較悠閒');
      expect(one?.text).not.toContain('寫完後再用一句話總結');
      expect(one?.text).not.toContain('send now');
      const two = claudeReplyDraft(real('two-queued'));
      expect(two?.text).toContain('中午我們在一處涼亭休息');
      expect(two?.text).not.toMatch(/第二則|第三則|send now/);
    });

    it('reads it in the moment the queued message shows before its hint does', () => {
      const draft = claudeReplyDraft(real('queued-before-hint'));
      expect(draft?.text).toContain('腦袋裡原本纏著的');
      expect(draft?.text).not.toContain('寫完後再用一句話總結');
    });

    it('is none while a tool runs, and once done', () => {
      expect(claudeReplyDraft(real('tool-running'))).toBeNull();
      expect(claudeReplyDraft(real('done'))).toBeNull();
    });
  });

  it('is none without an input box (a question, a menu, another program)', () => {
    expect(claudeReplyDraft('⏺ hello\n  world\n')).toBeNull();
    expect(claudeReplyDraft('')).toBeNull();
  });
});
