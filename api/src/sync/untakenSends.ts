import type { ConversationSegment, ManagedSession, UntakenSends } from '../records/types.js';
import { nextSendStage } from './sendLifecycle.js';

// What the user sent that the CLI never took in, when that CLI ends: kept on the session at
// `start_failed`, with why, instead of going with the conversation. Typed
// again only once the user starts or continues a CLI (services/queuedSend.ts).

/**
 * What `conversation`'s CLI leaves untaken as it ends, or null for none:
 * the message still held for it, and the ones typed that its transcript
 * never showed. Not one there is any sign it took (`receivedAt`), that it
 * gave back (`cancelled`) or that was already told as possibly lost
 * (`flagged`), and none when its transcript can't be told apart: what may
 * have arrived is never sent again. Judged on sends settled against the
 * transcript just before (polling settleOutgoingSends). Pure.
 */
export function untakenSends(session: Pick<ManagedSession, 'queuedSend'>, conversation: ConversationSegment, reason: string, now: string): UntakenSends | null {
  const { state } = conversation.transcript;
  const readable = state === 'resolved' || state === 'pending' || state === 'not_found';
  const sends = conversation.unconfirmedSends ?? [];
  const lost = readable ? sends.filter((send) => !send.receivedAt && !send.cancelled && !send.flagged) : [];
  const held = session.queuedSend;
  if (!lost.length && !held) return null;
  const from = lost.length ? 'awaiting' as const : held!.stage;
  const stage = from === 'start_failed' ? from : nextSendStage(from, lost.length ? 'cli_ended' : 'launch_failed');
  if (stage !== 'start_failed') return null;
  return {
    queuedSend: {
      // More than one goes as one message, in the order sent.
      text: [...lost.map((send) => send.text), ...(held ? [held.text] : [])].join('\n\n'),
      pastes: lost.length ? [] : held!.pastes,
      at: lost[0]?.at ?? held!.at, stage, since: now, reason, conversationId: conversation.id,
    },
    unconfirmedSends: sends.filter((send) => !lost.includes(send)),
  };
}
