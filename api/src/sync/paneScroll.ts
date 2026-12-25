import {
  PANE_HISTORY_MAX_LINES, PANE_HISTORY_MAX_PAGES, PANE_HISTORY_POLL_MS, PANE_HISTORY_REDRAW_WAIT_MS, PANE_SCROLL_SETTLE_MS,
} from '../config.js';
import { holdPane } from '../streams/pane-stream.js';
import type { PaneScrollSupport, RuntimeDriver } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';
import { followLive, paneLines, stitchPages, type HistoryPage, type PaneLine } from './paneHistory.js';

// A full-screen CLI's history for the terminal view, and the one place
// that knows whether its view is scrolled (ADR 0055 決策 3). tmux keeps
// no history of a CLI drawing its own full-screen view (Claude Code), so:
// - harvestHistory pages the CLI's own view back with its page-up key,
//   capturing every page, while it sits idle at its input box; puts the
//   pages back together (sync/paneHistory.ts) and always brings the view
//   back to the bottom, error or not. While it pages, the terminal view's
//   streams hold their captures (streams/pane-stream.ts holdPane) and judgments
//   that read the screen wait for it (captureAtBottom, captureForReplyPoll,
//   returnToBottom): it stops after the page it is on.
// - composeView gives a terminal view that history above the live screen,
//   following the screen as new output pushes rows off its top. When the
//   two stop lining up (a burst bigger than a screen between two looks, the
//   screen cleared), the history is dropped and marked to collect again.
// - Someone attached to the same tmux can still scroll the CLI from their
//   own terminal: the CLI shows that (its runtime's paneScroll.scrolledBack),
//   history is then neither collected nor followed, and judgments that read
//   the conversation area or a question on screen bring the view back down
//   first (captureAtBottom), as the reply poll does when a question took the
//   input box's place out of sight (captureForReplyPoll).

type Scrollable = Pick<RuntimeDriver, 'paneScroll'> | null | undefined;

type PaneHistoryState = {
  /** Oldest first: everything above `screen`. */
  history: PaneLine[];
  /** The conversation rows of the bottom screen the history leads into. */
  screen: PaneLine[];
  /** The collection reached the CLI's top: there is nothing older. */
  complete: boolean;
  /** The history stopped leading into the screen and was dropped: collect again. */
  lost: boolean;
};

type Harvest = { done: Promise<HarvestResult>; stop: boolean };

export type HarvestResult =
  | { status: 'collected'; lines: number; complete: boolean; pages: number; ms: number }
  // `reason`: unsupported (no verified paging, or not in its full-screen
  // view), busy (working, or a question or menu instead of the input box),
  // scrolled_back (scrolled from someone's own terminal: left be).
  | { status: 'unavailable'; reason: 'unsupported' | 'busy' | 'scrolled_back' };

const histories = new Map<string, PaneHistoryState>();
const harvests = new Map<string, Harvest>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether the CLI's history can be collected for the terminal view: its runtime knows how, and the pane is in its full-screen view. */
export function canScroll(runtime: Scrollable, alternate: boolean): boolean {
  return !!runtime?.paneScroll && alternate;
}

/** Whether this screen shows the CLI scrolled back from the bottom. */
export function showsScrolledBack(runtime: Scrollable, screen: string): boolean {
  return !!runtime?.paneScroll?.scrolledBack(screen);
}

/** Whether a collection could start on this screen (plain text): at the input box, not working, not scrolled. */
export function readyToHarvest(runtime: Scrollable, screen: string): boolean {
  const scroll = runtime?.paneScroll;
  return !!scroll && scroll.showsInputBox(screen) && !scroll.showsBusy(screen) && !scroll.scrolledBack(screen);
}

/** A collection running on this pane is asked to stop after its page, and waited for (back at the bottom). */
async function settleHarvest(tmuxName: string): Promise<void> {
  const running = harvests.get(tmuxName);
  if (!running) return;
  running.stop = true;
  await running.done.catch(() => {});
}

async function captureLines(tmuxName: string): Promise<{ lines: PaneLine[]; plain: string }> {
  const lines = paneLines(await multiplexer.readScreen(tmuxName, { ansi: true }));
  return { lines, plain: lines.map((line) => line.plain).join('\n') };
}

/** The next page once a page-up key went in: null when nothing changed (the top), else the screen once it read the same twice. */
async function nextPage(tmuxName: string, previous: string): Promise<{ lines: PaneLine[]; plain: string } | null> {
  const started = Date.now();
  let shown = await captureLines(tmuxName);
  while (shown.plain === previous) {
    if (Date.now() - started >= PANE_HISTORY_REDRAW_WAIT_MS) return null;
    await sleep(PANE_HISTORY_POLL_MS);
    shown = await captureLines(tmuxName);
  }
  for (;;) {
    await sleep(PANE_HISTORY_POLL_MS);
    const again = await captureLines(tmuxName);
    if (again.plain === shown.plain || Date.now() - started >= PANE_HISTORY_REDRAW_WAIT_MS) return again;
    shown = again;
  }
}

/**
 * Collects the CLI's history, at least `lines` lines of it or all of it,
 * replacing what was collected before. Only while the CLI sits idle at its
 * input box (`busy`: the caller knows of a reply or a question going on).
 * One at a time per pane: a second call gets the first one's result.
 */
export function harvestHistory(tmuxName: string, runtime: Scrollable, opts: { lines: number; busy?: boolean }): Promise<HarvestResult> {
  const running = harvests.get(tmuxName);
  if (running) return running.done;
  const harvest: Harvest = { done: Promise.resolve(null as never), stop: false };
  harvest.done = collect(tmuxName, runtime, opts, harvest).finally(() => harvests.delete(tmuxName));
  harvests.set(tmuxName, harvest);
  return harvest.done;
}

async function collect(tmuxName: string, runtime: Scrollable, opts: { lines: number; busy?: boolean }, harvest: Harvest): Promise<HarvestResult> {
  const scroll = runtime?.paneScroll;
  if (!scroll) return { status: 'unavailable', reason: 'unsupported' };
  const started = Date.now();
  const [bottom, size] = await Promise.all([captureLines(tmuxName), multiplexer.screenSize(tmuxName)]);
  if (!size?.alternate) return { status: 'unavailable', reason: 'unsupported' };
  if (scroll.scrolledBack(bottom.plain)) return { status: 'unavailable', reason: 'scrolled_back' };
  const bottomRows = scroll.historyRows(bottom.lines.map((line) => line.plain), 'bottom');
  if (opts.busy || !bottomRows || !readyToHarvest(runtime, bottom.plain)) return { status: 'unavailable', reason: 'busy' };

  const step = scroll.stepRows(bottomRows.end);
  const wanted = Math.min(Math.max(1, Math.floor(opts.lines)), PANE_HISTORY_MAX_LINES);
  const captures: PaneLine[][] = [bottom.lines];
  let top = false;
  let paged = false;
  const release = holdPane(tmuxName);
  try {
    let previous = bottom.plain;
    while (!harvest.stop && captures.length <= PANE_HISTORY_MAX_PAGES && (captures.length - 1) * Math.max(1, step) < wanted) {
      // Before the key: one that failed may still have gone in.
      paged = true;
      await multiplexer.sendKey(tmuxName, scroll.keys.up);
      const page = await nextPage(tmuxName, previous);
      if (!page) {
        top = true;
        break;
      }
      // Something other than the conversation came up (a question took the
      // input box's place): what was collected so far stands.
      if (!scroll.historyRows(page.lines.map((line) => line.plain), 'scrolled')) break;
      captures.push(page.lines);
      previous = page.plain;
    }
  } finally {
    if (paged) await backToBottom(tmuxName, scroll);
    release();
  }

  const pages: HistoryPage[] = captures.map((lines, i) => {
    const where = i === 0 ? 'bottom' : top && i === captures.length - 1 ? 'top' : 'scrolled';
    return { lines, ...(scroll.historyRows(lines.map((line) => line.plain), where) ?? { start: 0, end: 0 }) };
  });
  const { history, pagesUsed } = stitchPages(pages, step);
  histories.set(tmuxName, {
    history,
    screen: bottom.lines.slice(bottomRows.start, bottomRows.end),
    complete: top && pagesUsed === pages.length,
    lost: false,
  });
  return { status: 'collected', lines: history.length, complete: top && pagesUsed === pages.length, pages: pages.length - 1, ms: Date.now() - started };
}

// The jump key, then until the screen no longer shows itself scrolled.
async function backToBottom(tmuxName: string, scroll: PaneScrollSupport): Promise<void> {
  await multiplexer.sendKey(tmuxName, scroll.keys.bottom);
  const started = Date.now();
  while (Date.now() - started < PANE_SCROLL_SETTLE_MS) {
    await sleep(PANE_HISTORY_POLL_MS);
    let screen: string;
    try { screen = await multiplexer.readScreen(tmuxName); } catch { return; }
    if (!scroll.scrolledBack(screen)) return;
  }
}

export type ComposedView = {
  /** History lines (the last `lines` of them) above the screen as captured. */
  content: string;
  /** How many of `content`'s lines are history. */
  historyLines: number;
  /** Nothing older than the history exists. */
  complete: boolean;
  /** A collection could start now (readyToHarvest). */
  ready: boolean;
  /** The history was dropped (it stopped leading into the screen) and is worth collecting again. */
  lost: boolean;
};

/**
 * What a terminal view shows for one captured screen of a pane whose CLI's
 * history is collected (canScroll): the history, then the screen. With
 * attributes (`ansi`), the screen also moves the history along: rows new
 * output pushed off its top join it. A view without attributes only reads.
 */
export function composeView(tmuxName: string, runtime: Scrollable, screen: string, opts: { lines?: number; ansi: boolean }): ComposedView {
  const scroll = runtime?.paneScroll;
  const live = opts.ansi ? paneLines(screen) : screen.split('\n').map((line) => ({ ansi: line, plain: line.trimEnd() }));
  const plain = live.map((line) => line.plain).join('\n');
  const state = histories.get(tmuxName);
  const ready = readyToHarvest(runtime, plain);
  const rows = scroll && !scroll.scrolledBack(plain) ? scroll.historyRows(live.map((line) => line.plain), 'bottom') : null;
  if (state && rows && opts.ansi && !harvests.has(tmuxName)) {
    const now = live.slice(rows.start, rows.end);
    const next = followLive(state.history, state.screen, now);
    if (next) {
      state.history = next;
    } else {
      state.history = [];
      state.complete = false;
      state.lost = true;
    }
    state.screen = now;
  }
  // Scrolled from someone's own terminal, the screen isn't the bottom the
  // history leads into: the screen alone.
  const history = state && !scroll?.scrolledBack(plain) ? state.history : [];
  const shown = opts.lines === undefined ? history : history.slice(Math.max(0, history.length - opts.lines));
  const text = shown.map((line) => (opts.ansi ? line.ansi : line.plain));
  return {
    content: text.length ? `${text.join('\n')}\n${screen}` : screen,
    historyLines: text.length,
    complete: !!state?.complete,
    ready,
    lost: !!state?.lost,
  };
}

/**
 * Brings the CLI back to the bottom when its screen shows it scrolled back
 * (`screen`: one already captured). The key goes only on that evidence, so
 * a pane whose CLI has gone (a shell now) never gets it. True when it was
 * sent; the CLI has redrawn by the time this resolves.
 */
export async function returnToBottom(tmuxName: string, runtime: Scrollable, screen?: string): Promise<boolean> {
  await settleHarvest(tmuxName);
  const scroll = runtime?.paneScroll;
  if (!scroll) return false;
  let shown: string | null = screen ?? null;
  if (shown === null) {
    try { shown = await multiplexer.readScreen(tmuxName); } catch { return false; }
  }
  if (shown === null || !scroll.scrolledBack(shown)) return false;
  await multiplexer.sendKey(tmuxName, scroll.keys.bottom);
  await sleep(PANE_SCROLL_SETTLE_MS);
  return true;
}

/** The screen as the CLI shows it at the bottom, brought back down first when it was scrolled. */
export async function captureAtBottom(tmuxName: string, runtime: Scrollable): Promise<string> {
  await settleHarvest(tmuxName);
  const screen = await multiplexer.readScreen(tmuxName);
  if (!(await returnToBottom(tmuxName, runtime, screen))) return screen;
  return multiplexer.readScreen(tmuxName);
}

/**
 * The reply poll's look at the screen. Scrolled back (from someone's own
 * terminal) with the input box still at the bottom, nothing can be waiting
 * for an answer (a question takes the box's place), so the reader is left
 * where they are; but what is above the box is history, so `scrolledBack`
 * says the screen can't tell busy from idle. Scrolled back with the box
 * gone, something took its place out of sight: back to the bottom, so it
 * is seen.
 */
export async function captureForReplyPoll(tmuxName: string, runtime: Scrollable): Promise<{ screen: string; scrolledBack: boolean }> {
  await settleHarvest(tmuxName);
  const screen = await multiplexer.readScreen(tmuxName);
  const scroll = runtime?.paneScroll;
  if (!scroll?.scrolledBack(screen)) return { screen, scrolledBack: false };
  if (scroll.showsInputBox(screen)) return { screen, scrolledBack: true };
  await returnToBottom(tmuxName, runtime, screen);
  return { screen: await multiplexer.readScreen(tmuxName), scrolledBack: false };
}

/** The last terminal view of this pane closed: its collected history goes (the next view collects it again). */
export function viewClosed(tmuxName: string): void {
  histories.delete(tmuxName);
}

export function __resetForTests(): void {
  histories.clear();
  harvests.clear();
}
