import path from 'node:path';
import { CLI_EVENTS_DIR } from '../config.js';
import { addLaunchSettings } from '../runtimes/launch-settings.js';
import { findActiveConversation, type ConversationSegment, type ManagedSession } from '../records/types.js';
import { claudeLifecycleSettings } from './claude.js';
import { hasLifecycleHooks, lifecycleWrittenSince, pruneLifecycle, readLifecycle, turnView, type TurnView } from './inbox.js';
import type { CliLifecycleEvent } from './types.js';

// When a CLI's turns start and end, as the CLI itself says through its
// documented hooks (ADR 0071): the
// authority for a turn's end wherever the hook is there. The transcript is
// read for what a turn contains; the pane and the transcript's quiet are a
// fallback for a CLI that has no hook (an adopted tmux, a conversation
// opened before the hook was added), and a session that uses it says so.
//
//   claude-hook.ts  the hook process Claude Code runs (writes a file only)
//   claude.ts       its settings for the launch, its lines as our events
//   inbox.ts        reading the files, what a turn looks like from them
//
// Used by: sync/ (polling/index.ts: ends the turn on the hook's word, keeps the
// pane from ending a turn the hook says is going) and module-host/sessions.ts
// (the turn-ended watch, with the hook's reply). Removing it: drop the
// registration in main.ts; with no file ever written, every session falls
// back to the transcript and pane as before.

export type { CliLifecycleEvent, TurnView };
export { turnView };

/** Files no CLI wrote to for this long are removed at start. */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;

/** Adds the hook to Claude Code's launches and clears old files; main.ts calls it once. */
export function registerCliLifecycle(dir = CLI_EVENTS_DIR): () => void {
  void pruneLifecycle(dir, KEEP_MS).catch((err: unknown) => console.warn('[cli-events] prune failed', err));
  return addLaunchSettings('claude-code', () => claudeLifecycleSettings(path.join(dir, 'claude')));
}

/** The provider and its session id the hook files are named by, when the conversation has both. */
function keyOf(conversation: Pick<ConversationSegment, 'provider' | 'providerSessionId'> | null | undefined): { provider: string; id: string } | null {
  const provider = conversation?.provider ?? null;
  const id = conversation?.providerSessionId ?? null;
  return provider && id && hasLifecycleHooks(provider) ? { provider, id } : null;
}

/** Every event the hook wrote for this conversation; [] without a hook. */
export async function lifecycleEvents(
  conversation: Pick<ConversationSegment, 'provider' | 'providerSessionId'> | null | undefined,
  dir = CLI_EVENTS_DIR,
): Promise<CliLifecycleEvent[]> {
  const key = keyOf(conversation);
  return key ? readLifecycle(dir, key.provider, key.id).catch(() => []) : [];
}

/**
 * The CLI session that began in `pane` with `cause` at or after `sinceMs`
 * (its hook's first session_started), other than `except`; null when none
 * did (or more than one: not told apart, nothing guessed).
 */
export async function sessionStartedIn(provider: string, pane: string, cause: string, sinceMs: number, except: string, dir = CLI_EVENTS_DIR): Promise<{ providerSessionId: string; at: string } | null> {
  const written = await lifecycleWrittenSince(dir, provider, sinceMs);
  const matches = written.flatMap(({ providerSessionId, events }) => {
    const start = events.find((event) => event.kind === 'session_started');
    return providerSessionId !== except && start && start.pane === pane && start.cause === cause && Date.parse(start.at) >= sinceMs
      ? [{ providerSessionId, at: start.at }] : [];
  });
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * The latest CLI session start the hook saw in `pane` at or after `sinceMs`,
 * whatever its cause and session id (every start, not only each id's first:
 * a resumed id's file holds the starts of its earlier runs too); null when
 * none. A later start in the pane is what runs there now.
 */
export async function latestStartIn(provider: string, pane: string, sinceMs: number, dir = CLI_EVENTS_DIR): Promise<{ providerSessionId: string; at: string; cause: string | null } | null> {
  const written = await lifecycleWrittenSince(dir, provider, sinceMs);
  let latest: { providerSessionId: string; at: string; cause: string | null; ms: number } | null = null;
  for (const { providerSessionId, events } of written) {
    for (const event of events) {
      if (event.kind !== 'session_started' || event.pane !== pane) continue;
      const ms = Date.parse(event.at);
      if (Number.isNaN(ms) || ms < sinceMs || (latest && ms <= latest.ms)) continue;
      latest = { providerSessionId, at: event.at, cause: event.cause ?? null, ms };
    }
  }
  return latest && { providerSessionId: latest.providerSessionId, at: latest.at, cause: latest.cause };
}

/** The session's current turn as the hook tells it (from its latest send); null without a hook. */
export async function currentTurnView(session: ManagedSession, conversation?: ConversationSegment | null, dir = CLI_EVENTS_DIR): Promise<TurnView | null> {
  const active = conversation ?? findActiveConversation(session);
  if (!keyOf(active)) return null;
  const since = Date.parse(active?.lastUserMessageAt ?? session.lastUserMessageAt ?? '');
  return turnView(await lifecycleEvents(active, dir), since);
}
