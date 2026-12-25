import { handoffMessageKind } from '../../contract/continuity.js';
import type { ModuleConversation, ModuleHandoffRecord, ModuleHost } from '../../module-host/types.js';

// Conversations started by a handoff before handoffs were written on them
// (ModuleConversation.handoff): found from the briefing message the
// handoff typed, at start-up. The
// brief's file name carries only the handoff id's first 8 characters, so
// that is all an older one is known by. Only fills in what is missing, so
// running it again changes nothing.

const BRIEF_FILE = /\.hestia[/\\]handoffs[/\\]([^/\\\s（）()]+-([0-9a-f]{8})\.md)/;
// The briefing is the conversation's first message; a few are looked at in
// case something came before it.
const LOOKED_AT = 3;

/** The conversations of every session, the trash's too (one restored later shows its handoffs), and writing a handoff on one. */
export type SegmentBackfillPorts = Pick<NonNullable<ModuleHost['conversations']>, 'list' | 'recordHandoff'>;

/** The handoff an older conversation started from, when its briefing says so. */
export function derivedHandoff(conversation: ModuleConversation, previous: ModuleConversation | undefined): ModuleHandoffRecord | null {
  if (conversation.handoff || conversation.startReason !== 'provider_switch') return null;
  for (const turn of conversation.turns.slice(0, LOOKED_AT)) {
    const text = turn.user?.text ?? '';
    if (handoffMessageKind(text) !== 'brief') continue;
    const match = BRIEF_FILE.exec(text);
    if (!match) return null;
    return {
      handoffId: match[2]!,
      trigger: null,
      fromConversationId: previous?.conversationId ?? null,
      briefSource: null,
      source: null,
      briefNote: null,
      briefNoteCode: null,
      confirm: null,
      briefAmended: null,
      derived: true,
      briefFile: `.hestia/handoffs/${match[1]}`,
    };
  }
  return null;
}

/** How many conversations it filled in. */
export async function backfillSegmentHandoffs(ports: SegmentBackfillPorts): Promise<number> {
  let filled = 0;
  const sessions = new Map<string, ModuleConversation[]>();
  for (const conversation of await ports.list()) {
    const known = sessions.get(conversation.sessionId);
    if (known) known.push(conversation);
    else sessions.set(conversation.sessionId, [conversation]);
  }
  for (const unordered of sessions.values()) {
    const conversations = unordered.sort((a, b) => a.sequence - b.sequence);
    for (const [index, conversation] of conversations.entries()) {
      const handoff = derivedHandoff(conversation, conversations[index - 1]);
      if (!handoff) continue;
      await ports.recordHandoff(conversation.sessionId, conversation.conversationId, handoff);
      filled += 1;
    }
  }
  return filled;
}
