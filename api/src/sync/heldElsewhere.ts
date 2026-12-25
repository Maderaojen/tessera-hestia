import { livePidRecords, processAlive, type ClaudePidRecord } from '../runtimes/claude-outside.js';
import * as registry from '../registry/index.js';
import { findActiveConversation, type ManagedSession } from '../records/types.js';

// The same conversation open in two CLIs at once (2026-11-23, Zhuyin: the
// user's own tmux still ran `claude --resume <id>` after the conversation
// was continued in Hestia). Both write the one transcript, interleaved, and
// Claude Code's remote control goes to whichever came first. Claude Code's
// own record of each live process (`<home>/sessions/<pid>.json`, the same
// file moving a tmux in reads — undocumented, verified 2.1.304–2.1.330 in
// cli-version-alignment.md) names the conversation and the tmux it runs
// in; another live one on this session's conversation, not in this
// session's own tmux, is told to the user (session-dto: lastError's text)
// so they close one. Claude only: Codex holds a thread lock instead.

/** How often one session's conversation is looked for elsewhere. */
export const LOOK_EVERY_MS = 10_000;

const lookedAt = new Map<string, number>();

/** The live process records other than this session's own on its active conversation. */
export function holdersElsewhere(session: Pick<ManagedSession, 'tmuxName'>, providerSessionId: string, records: readonly ClaudePidRecord[]): ClaudePidRecord[] {
  const id = providerSessionId.toLowerCase();
  return records.filter((record) => record.sessionId === id && record.tmuxSession !== session.tmuxName);
}

/** Looks (at most every LOOK_EVERY_MS) and records it on the session only when it changed. */
export async function noteHeldElsewhere(
  session: ManagedSession,
  deps: { records?: (home: string) => Promise<ClaudePidRecord[]>; now?: number } = {},
): Promise<void> {
  const now = deps.now ?? Date.now();
  if (now - (lookedAt.get(session.id) ?? 0) < LOOK_EVERY_MS) return;
  lookedAt.set(session.id, now);
  const conversation = findActiveConversation(session);
  const home = conversation?.launchProfile?.home;
  let held: ManagedSession['heldElsewhere'] = null;
  if (conversation?.provider === 'claude' && conversation.providerSessionId && !conversation.endedAt && home) {
    const records = await (deps.records ?? ((h: string) => livePidRecords([{ home: h, conversationRoot: '', profileId: '' }], processAlive)))(home).catch(() => []);
    const other = holdersElsewhere(session, conversation.providerSessionId, records)[0];
    if (other) held = { tmuxSession: other.tmuxSession ?? null };
  }
  const was = session.heldElsewhere ?? null;
  if ((was?.tmuxSession ?? undefined) === (held?.tmuxSession ?? undefined) && !!was === !!held) return;
  await registry.updateSession(session.id, { heldElsewhere: held });
}
