import { lifecycleEvents, sessionStartedIn } from '../cli-events/index.js';
import * as registry from '../registry/index.js';
import type { ConversationSegment, ManagedSession } from '../records/types.js';
import { resetTurnWatch, trackerFor } from './tracker.js';

// /clear typed into the CLI itself, in its terminal (2026-11-14, ticket
// 「終端機裡打 /clear 也要接得上」): the app's composer and 建立新的對話 go
// transitions.clearAndRelaunch, which ends the CLI and records the new
// conversation itself; typed in the terminal, Claude Code goes on in the
// same process under a new session id, and the app kept reading the old
// transcript: nothing of the new conversation was shown, its turns never
// ended, the ledger never read them (found trying it). Claude Code's hooks
// say it (documented: SessionEnd `reason`, SessionStart `source`, both
// 'clear'); Hestia's hook keeps the tmux pane on both (cli-events/
// claude-hook.ts), so the new session id is the one that began with a
// clear in this session's pane after the old one ended so — never a guess
// by folder or time alone. Then the conversation ends and a new one begins
// as the app's own clear has it (registry.commitTypedClear). A CLI
// launched before SessionStart was kept (2026-11-14) never says it: as
// before, until it is relaunched.

/** How far apart the old session's end and the new one's start may be told (hook clocks, the same host). */
const SLACK_MS = 2_000;
/** How long after the clear the new session's start is looked for; then left alone (no scan every tick). */
const LOOK_FOR_MS = 60_000;

/** The clears already looked for in vain, by session: the end's time. */
const given = new Map<string, string>();

/**
 * The session's active conversation ended with a /clear typed into the
 * CLI: the session moves to the new one. True when it did (the caller stops
 * there; the next tick binds the new transcript). Goes by the hook only,
 * not the transcript: a conversation cleared before its first message has
 * none to bind.
 */
export async function followTypedClear(session: ManagedSession, conversation: ConversationSegment | undefined, now = Date.now()): Promise<boolean> {
  if (!conversation?.provider || !conversation.providerSessionId || conversation.endedAt) return false;
  const last = (await lifecycleEvents(conversation)).at(-1);
  if (!last || last.kind !== 'session_ended' || last.cause !== 'clear' || !last.pane) return false;
  if (given.get(session.id) === last.at) return false;
  const endedMs = Date.parse(last.at);
  const next = await sessionStartedIn(conversation.provider, last.pane, 'clear', endedMs - SLACK_MS, conversation.providerSessionId);
  if (!next) {
    if (now - endedMs > LOOK_FOR_MS) given.set(session.id, last.at);
    return false;
  }
  const moved = await registry.commitTypedClear(session.id, {
    expectedConversationId: conversation.id,
    previousProviderSessionId: conversation.providerSessionId,
    providerSessionId: next.providerSessionId,
    startedAt: next.at,
  });
  if (!moved) return false;
  given.delete(session.id);
  resetTurnWatch(session.id);
  trackerFor(session.id).ready = undefined;
  return true;
}
