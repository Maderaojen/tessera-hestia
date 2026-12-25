import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claudeAdapter } from '../../src/providers/claude.js';
import { cancelledTextInBox, claudeClearInputKeys, claudeInputBoxTop, claudeInputBoxTopMaybeCut, readClaudeInputText } from '../../src/providers/claude-input-box.js';

// Real panes, Claude Code 2.1.314 in an isolated tmux (capture-pane -e,
// 120×40): a send cancelled by Esc before any reply came back into the box.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/cancelled-send');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, `claude.${name}.2.1.314.ansi.txt`), 'utf-8');

const E = '\x1b';
const RULE = `${E}[38;5;244m${'─'.repeat(60)}`;
const pane = (...box: string[]) => ['⏺ done.', '', RULE, ...box, RULE, `${E}[39m  ⏵⏵ auto mode on`, ''].join('\n');

const FORTY_LINES = Array.from({ length: 40 }, (_, i) => `第${i + 1}行：這是測試用的一行文字，請不要回覆太長`).join('\n');
const THREE_HUNDRED_LINES = Array.from({ length: 300 }, (_, i) => `第${i + 1}行：這是測試用的一行文字，請只回覆「好」`).join('\n');

describe('readClaudeInputText', () => {
  it('reads the text a cancelled send left in the box', () => {
    expect(readClaudeInputText(fixture('early-esc'))).toBe('給我一段200字中文');
  });

  it('reads several lines, without the indent of the ones after the first', () => {
    expect(readClaudeInputText(fixture('early-esc-multiline'))).toBe('第一行：請寫一句話\n第二行：短一點\n第三行：謝謝');
  });

  it('reads the rows a long box still shows: the end of the text', () => {
    const text = readClaudeInputText(fixture('early-esc-box-scrolled'));
    expect(text?.startsWith('第26行')).toBe(true);
    expect(FORTY_LINES.endsWith(text!)).toBe(true);
  });

  it('reads a long paste as the placeholder the CLI shows', () => {
    expect(readClaudeInputText(fixture('early-esc-pasted'))).toBe('[Pasted text #2 +299 lines]');
  });

  it('reads an empty box after Esc once the reply had started', () => {
    expect(readClaudeInputText(fixture('late-esc'))).toBe('');
  });

  it('reads dim text (the first-start placeholder, a suggestion, the queued hint) as empty', () => {
    expect(readClaudeInputText(pane(`${E}[39m❯\u00a0${E}[2mTry "fix typecheck errors"${E}[0m`))).toBe('');
    expect(readClaudeInputText(pane(`${E}[39m❯\u00a0${E}[2mPress up to edit queued messages${E}[0m`))).toBe('');
  });

  it('is null when no input box is on screen', () => {
    expect(readClaudeInputText('⏺ done.\n\n Rewind\n Nothing to rewind to yet.\n')).toBeNull();
  });
});

describe('where the input box is', () => {
  const working = ['⏺ Bash(npm test)', '  ⎿  Running…', '', '✽ Doing… (4s · ↓ 156 tokens)', '', '─'.repeat(60), '❯ ', '─'.repeat(60), '  ⏵⏵ auto mode on'];

  it('is its top rule, with or without the session name on it', () => {
    expect(claudeInputBoxTop(working)).toBe(5);
    expect(claudeInputBoxTop([...working.slice(0, 5), `${'─'.repeat(40)} my-session ─`, ...working.slice(6)])).toBe(5);
  });

  it('is nowhere for a prompt echoed in the scrollback', () => {
    expect(claudeInputBoxTop(['❯ /status', '─'.repeat(60), '  Status', '─'.repeat(60)])).toBe(-1);
  });

  it('keeps a working CLI busy, never idle, when the capture ends inside the box', () => {
    const cut = working.slice(0, 7);
    expect(claudeInputBoxTop(cut)).toBe(-1);
    expect(claudeInputBoxTopMaybeCut(cut)).toBe(5);
    // Rows typed into the box push the spinner out of the lines looked at,
    // unless the box itself is known to start above them.
    const tallDraft = [...cut, '  second line', '  third line', '  fourth line'].join('\n');
    expect(claudeAdapter.paneShowsBusy?.(tallDraft)).toBe(true);
    expect(claudeAdapter.paneShowsIdle?.(tallDraft)).toBe(false);
  });
});

describe('cancelledTextInBox', () => {
  it('matches the whole text, whatever the wrapping', () => {
    expect(cancelledTextInBox('給我一段200字中文', '給我一段200字中文')).toBe(true);
    expect(cancelledTextInBox('第一行：請寫一句話\n第二行：短一點', '第一行：請寫一句話 第二行：短一點')).toBe(true);
  });

  it('matches the end of a long text the box scrolled to', () => {
    expect(cancelledTextInBox(readClaudeInputText(fixture('early-esc-box-scrolled'))!, FORTY_LINES)).toBe(true);
  });

  it('matches the pasted-text placeholder by its line count', () => {
    expect(cancelledTextInBox('[Pasted text #2 +299 lines]', THREE_HUNDRED_LINES)).toBe(true);
    expect(cancelledTextInBox('[Pasted text #2 +12 lines]', THREE_HUNDRED_LINES)).toBe(false);
  });

  it('does not match an empty box, other text, or the text with more typed after it', () => {
    expect(cancelledTextInBox('', '給我一段200字中文')).toBe(false);
    expect(cancelledTextInBox('別的字', '給我一段200字中文')).toBe(false);
    expect(cancelledTextInBox('給我一段200字中文給我一段200字中文', '給我一段200字中文')).toBe(false);
    // A short end of the text is too likely to be something typed.
    expect(cancelledTextInBox('中文', '給我一段200字中文')).toBe(false);
  });
});

describe('claudeClearInputKeys', () => {
  it('presses C-u and BSpace at least once per row the text can take, and ends on C-u', () => {
    const keys = claudeClearInputKeys('第一行\n第二行\n第三行');
    expect(keys.filter((key) => key === 'C-u').length).toBeGreaterThanOrEqual(4);
    expect(keys.at(-1)).toBe('C-u');
    expect(keys.every((key) => key === 'C-u' || key === 'BSpace')).toBe(true);
  });

  it('counts the rows a long line wraps into', () => {
    expect(claudeClearInputKeys('字'.repeat(400)).filter((key) => key === 'C-u').length).toBeGreaterThanOrEqual(8);
  });
});
