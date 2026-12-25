// Putting a full-screen CLI's history back together from the pages its own
// scrolling shows (ADR 0055 決策 3; sync/paneScroll.ts pages it, the
// runtime says which rows of a page are conversation). Pure: no tmux here.
//
// Each page is one capture. Page 0 is the screen at the bottom; page i+1 is
// the CLI scrolled back one more step. Consecutive pages share rows: page
// i+1's row r is page i's row r - d, d the step (Claude Code 2.1.312: half
// the conversation area, a shorter one at the very top). d is found by
// matching the rows both pages show, not assumed, so a redraw that differs
// (the hint, a row the CLI pins at the top) can't shift the history: those
// rows are left out of a page before matching (PaneScrollSupport.historyRows).

import { stripAnsi } from '../providers/pane-ansi.js';

/** One line as captured, with its attributes (`-e`) and as plain text. */
export type PaneLine = { ansi: string; plain: string };

/** One capture, and the rows of it that are conversation: [start, end). */
export type HistoryPage = { lines: readonly PaneLine[]; start: number; end: number };

// Fewer rows in common than this and two pages aren't taken for neighbours.
export const MIN_OVERLAP_ROWS = 3;

// eslint-disable-next-line no-control-regex -- the real escape bytes are what this matches.
const SGR = /\x1b\[[0-9;:]*m/g;

function isReset(sgr: string): boolean {
  const body = sgr.slice(2, -1);
  return body === '' || body === '0';
}

/**
 * A capture's lines, each one standing on its own: tmux's `-e` writes an
 * attribute once and leaves it on across a newline until it changes, so a
 * line taken out of its page would lose the colour it starts in, or carry
 * one into the next. Every line gets the attributes it starts in in front
 * and a reset behind.
 */
export function paneLines(ansiText: string): PaneLine[] {
  const out: PaneLine[] = [];
  let carried: string[] = [];
  for (const raw of ansiText.split('\n')) {
    const lead = carried.join('');
    for (const sgr of raw.match(SGR) ?? []) {
      if (isReset(sgr)) carried = [];
      else carried.push(sgr);
    }
    const plain = stripAnsi(raw).trimEnd();
    out.push({ ansi: lead || raw.includes('\x1b') ? `${lead}${raw}\x1b[0m` : raw, plain });
  }
  return out;
}

function rowsAgree(upper: HistoryPage, lower: HistoryPage, d: number): number {
  // upper row r is lower row r - d.
  const from = Math.max(upper.start, lower.start + d);
  const to = Math.min(upper.end, lower.end + d);
  if (to - from < MIN_OVERLAP_ROWS) return -1;
  for (let r = from; r < to; r++) {
    if (upper.lines[r]!.plain !== lower.lines[r - d]!.plain) return -1;
  }
  return to - from;
}

/**
 * How far `upper` (one step further back) is scrolled from `lower`, in rows:
 * the step they agree on, `expected` first when it fits, else the smallest
 * (most rows in common). Null when no step lines them up.
 */
export function stepBetween(upper: HistoryPage, lower: HistoryPage, expected: number | null): number | null {
  if (expected !== null && expected > 0 && rowsAgree(upper, lower, expected) >= 0) return expected;
  const most = Math.max(upper.end, lower.end);
  for (let d = 1; d < most; d++) if (rowsAgree(upper, lower, d) >= 0) return d;
  return null;
}

export type Stitched = {
  /** Everything above page 0's first row, oldest first. */
  history: PaneLine[];
  /** How many pages lined up: fewer than given when one didn't (what came before it is kept). */
  pagesUsed: number;
};

/**
 * The history above page 0, from pages ordered bottom first. `expectedStep`:
 * the runtime's step for this pane, a tie-break only.
 */
export function stitchPages(pages: readonly HistoryPage[], expectedStep: number | null): Stitched {
  if (pages.length === 0) return { history: [], pagesUsed: 0 };
  // Absolute row of each page's row 0, page 0 at 0, earlier lines negative.
  const lineAt = new Map<number, PaneLine>();
  let top = 0;
  let pos = 0;
  let step = expectedStep;
  let used = 1;
  for (let i = 1; i < pages.length; i++) {
    const d = stepBetween(pages[i]!, pages[i - 1]!, step);
    if (d === null) break;
    step = d;
    pos -= d;
    used++;
    const page = pages[i]!;
    for (let r = page.start; r < page.end; r++) {
      const at = pos + r;
      if (at < pages[0]!.start && !lineAt.has(at)) lineAt.set(at, page.lines[r]!);
      top = Math.min(top, at);
    }
  }
  const history: PaneLine[] = [];
  for (let at = top; at < pages[0]!.start; at++) {
    const line = lineAt.get(at);
    // Pages that line up cover every row between them; a hole would mean a
    // page reached further back than its rows say, so stop short of it.
    if (!line) {
      history.length = 0;
      continue;
    }
    history.push(line);
  }
  return { history, pagesUsed: used };
}

// How many rows with text the live screen's top must share with the screen
// before it to be taken for the same conversation moved up.
export const LIVE_MATCH_TEXT_ROWS = 4;

/**
 * The history once the live screen moved on from `before` (the
 * conversation rows of the screen the history was last followed to; `live`
 * the ones now, both at the bottom): new output pushes rows off the top,
 * and they join the history; a block that shrinks (2.1.312: a finished
 * tool call folds into one line) pulls rows back down out of it. Null when
 * the two don't line up (more than a screen came at once, the screen was
 * cleared): the history no longer leads into the screen.
 *
 * Only the live screen's top is matched: lower down, while the CLI works,
 * its blocks are redrawn in place ("Running 1 shell command…" becomes
 * "⏺ Running 2 shell commands…", the spinner ticks), but what reached the
 * top is settled.
 */
export function followLive(history: readonly PaneLine[], before: readonly PaneLine[], live: readonly PaneLine[]): PaneLine[] | null {
  let block = 0;
  let text = 0;
  while (block < live.length && text < LIVE_MATCH_TEXT_ROWS) {
    if (live[block]!.plain.trim() !== '') text++;
    block++;
  }
  if (text < LIVE_MATCH_TEXT_ROWS) return null;
  const all = [...history, ...before];
  const matchesAt = (p: number) => {
    for (let i = 0; i < block; i++) if (live[i]!.plain !== all[p + i]!.plain) return false;
    return true;
  };
  // Moved up (or not at all) first, the nearest; then pulled back down.
  for (let p = history.length; p + block <= all.length; p++) if (matchesAt(p)) return all.slice(0, p);
  // No further back than a screen: a pulled-back block is never taller.
  const lowest = Math.max(0, history.length - live.length);
  for (let p = Math.min(history.length - 1, all.length - block); p >= lowest; p--) if (matchesAt(p)) return all.slice(0, p);
  return null;
}
