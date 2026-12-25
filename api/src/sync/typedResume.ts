import { latestStartIn } from '../cli-events/index.js';
import * as multiplexer from '../multiplexer/index.js';
import * as registry from '../registry/index.js';
import { inTransition, type ConversationSegment, type ManagedSession } from '../records/types.js';
import { resetTurnWatch, trackerFor } from './tracker.js';

// /resume typed into the CLI itself, in its terminal (2026-11-23, ticket
// 「從 tmux 轉進來的 Zhuyin，對話回不去」): Claude Code goes on in the same
// process in the conversation picked, under that one's session id, and
// keeps writing that one's transcript. Hestia kept its own record and read
// the old id's transcript — which, for a CLI resumed away before its first
// message, never existed: the chat showed nothing, every send stayed
// unconfirmed, the ledger never read the replies. Claude Code's hook says
// it (documented: SessionStart `source: 'resume'`); Hestia's hook keeps the
// tmux pane on it (cli-events/claude-hook.ts). So: the latest start in this
// session's own pane since its conversation began, when it is a resume of
// another session id, is what runs there now — never a guess by folder or
// time alone. The old one never says it ended (no SessionEnd on a resume
// before any message), so this goes by the start alone. The app's own
// switch, clear, relaunch and recovery also start a CLI with `resume`; they
// hold a pending transition meanwhile and bind the id themselves, so none
// of them is taken for this.

/** How far a hook's clock may run behind the conversation's recorded start (the same host). */
const SLACK_MS = 2_000;
/** How often one session's pane is looked at for a new start; the hook files are read at most this often. */
export const LOOK_EVERY_MS = 5_000;

const lookedAt = new Map<string, number>();

/**
 * The session's CLI was told /resume in its terminal: the session moves to
 * the conversation it resumed. True when it did (the caller stops there;
 * the next tick binds the transcript).
 */
export async function followTypedResume(
  session: ManagedSession,
  conversation: ConversationSegment | undefined,
  deps: { paneOf?: (tmuxName: string) => Promise<string | null>; now?: number } = {},
): Promise<boolean> {
  if (!conversation?.provider || !conversation.providerSessionId || conversation.endedAt) return false;
  if (inTransition(session) || session.status === 'dead') return false;
  const now = deps.now ?? Date.now();
  if (now - (lookedAt.get(session.id) ?? 0) < LOOK_EVERY_MS) return false;
  lookedAt.set(session.id, now);
  let pane: string | null;
  try {
    pane = await (deps.paneOf ?? multiplexer.paneId)(session.tmuxName);
  } catch {
    return false;
  }
  if (!pane) return false;
  const since = Date.parse(conversation.startedAt) - SLACK_MS;
  if (Number.isNaN(since)) return false;
  const latest = await latestStartIn(conversation.provider, pane, since);
  if (!latest || latest.cause !== 'resume' || latest.providerSessionId === conversation.providerSessionId) return false;
  const moved = await registry.commitTypedResume(session.id, {
    expectedConversationId: conversation.id,
    previousProviderSessionId: conversation.providerSessionId,
    providerSessionId: latest.providerSessionId,
    startedAt: latest.at,
  });
  if (!moved) return false;
  lookedAt.delete(session.id);
  resetTurnWatch(session.id);
  trackerFor(session.id).ready = undefined;
  return true;
}
