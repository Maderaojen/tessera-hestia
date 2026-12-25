import { CLI_SUGGESTION_RECHECK_MS, CLI_SUGGESTION_REUSE_MS, CLI_SUGGESTION_SAMPLE_MS, CLI_SUGGESTION_WATCH_MS } from '../config.js';
import { recentAnsiCapture } from '../streams/pane-stream.js';
import { stripAnsi } from '../providers/pane-ansi.js';
import * as registry from '../registry/index.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';
import { activeTurnPhase, deriveSessionActivity, type ManagedSession, findActiveConversation } from '../records/types.js';

// The next message the CLI itself suggests (Claude Code's dim ghost text,
// providers/claude-suggestion.ts), kept on the session for the chat to
// offer. Display only: what decides delivery, idleness and prompts reads
// the pane without attributes and never looks at this.
//
// Cheap by design. Idle sessions aren't otherwise captured, so the pane is
// read only for CLI_SUGGESTION_WATCH_MS after a turn goes idle (every
// CLI_SUGGESTION_SAMPLE_MS), then only every CLI_SUGGESTION_RECHECK_MS while
// a suggestion stands. An open terminal view already captures the pane with
// attributes; its capture is used instead when it is fresh. A pane with no
// output since it was last captured (tmux's window activity, read in the
// poll pass's one list-panes) shows the same suggestion: not captured again
// (Q-T1003: a dozen idle sessions' rechecks were about 40 tmux processes a
// minute).

// capturedAt and activity: when the pane was last captured, and its
// window's last output (seconds) as of then; null when not known.
type Watch = { idleSince: number; sampledAt: number; capturedAt: number; activity: number | null };

const watches = new Map<string, Watch>();
// More than a pane's rows (the app opens them 40 high); the input box and
// footer are its last few.
const SCREEN_TAIL_LINES = 60;

export type SuggestionPorts = {
  now: () => number;
  // The pane with attributes, screen only; null when it can't be read.
  capture: (tmuxName: string) => Promise<string | null>;
  recent: (tmuxName: string, maxAgeMs: number) => string | null;
  // When the pane last had output (whole seconds), when the poll pass knows; null otherwise.
  activity: (tmuxName: string) => Promise<number | null>;
};

const defaultPorts: SuggestionPorts = {
  now: () => Date.now(),
  capture: (tmuxName) => multiplexer.readScreen(tmuxName, { ansi: true }).catch(() => null),
  recent: (tmuxName, maxAgeMs) => recentAnsiCapture(tmuxName, maxAgeMs),
  activity: async (tmuxName) => {
    try {
      return await multiplexer.screenActivity(tmuxName);
    } catch {
      return null;
    }
  },
};

function readerFor(session: ManagedSession): RuntimeDriver | undefined {
  const conversation = findActiveConversation(session);
  const runtime = recordedRuntime(session, conversation);
  return runtime?.readPaneSuggestion ? runtime : undefined;
}

function sittingIdle(session: ManagedSession): boolean {
  return session.status === 'ready' && !session.clearPending && !session.pendingInteraction && !session.startupPrompt
    && activeTurnPhase(session) === 'idle' && deriveSessionActivity(session) === 'idle' && session.backgroundTurn !== true;
}

/** Reads (when due) and stores the session's suggestion; writes only on change. */
export async function refreshCliSuggestion(session: ManagedSession, ports: SuggestionPorts = defaultPorts): Promise<void> {
  const runtime = readerFor(session);
  const current = session.cliSuggestion ?? null;
  if (!runtime || !sittingIdle(session)) {
    watches.delete(session.id);
    if (current !== null) await registry.updateSession(session.id, { cliSuggestion: null });
    return;
  }
  const now = ports.now();
  let watch = watches.get(session.id);
  if (!watch) {
    watch = { idleSince: now, sampledAt: Number.NEGATIVE_INFINITY, capturedAt: Number.NEGATIVE_INFINITY, activity: null };
    watches.set(session.id, watch);
  }
  const reused = ports.recent(session.tmuxName, CLI_SUGGESTION_REUSE_MS);
  const watching = now - watch.idleSince < CLI_SUGGESTION_WATCH_MS;
  const interval = watching ? CLI_SUGGESTION_SAMPLE_MS : current !== null ? CLI_SUGGESTION_RECHECK_MS : null;
  const due = interval !== null && now - watch.sampledAt >= interval;
  if (reused === null && !due) return;
  let pane: string | null;
  if (reused !== null) {
    // A terminal view's capture reaches back into history; only its end is
    // the screen the CLI is drawing now.
    pane = reused.split('\n').slice(-SCREEN_TAIL_LINES).join('\n');
  } else {
    const activity = await ports.activity(session.tmuxName);
    // The same output as at the last capture, and from a second before it
    // (output later in that second has the same stamp): the same screen.
    if (activity !== null && activity === watch.activity && activity < Math.floor(watch.capturedAt / 1000)) {
      watch.sampledAt = now;
      return;
    }
    pane = await ports.capture(session.tmuxName);
    if (pane !== null) {
      watch.capturedAt = now;
      watch.activity = activity;
    }
  }
  watch.sampledAt = now;
  if (pane === null) return;
  // Only the input box at rest counts: a local panel, a prompt or a busy
  // footer means whatever looks like one isn't offered.
  const idle = runtime.paneShowsIdle ? runtime.paneShowsIdle(stripAnsi(pane)) : true;
  const next = idle ? runtime.readPaneSuggestion!(pane) : null;
  if (next === current) return;
  await registry.updateSession(session.id, { cliSuggestion: next });
}

export function __resetCliSuggestionsForTests(): void {
  watches.clear();
}
