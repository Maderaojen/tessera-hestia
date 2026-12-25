import { handoffMessageKind } from './continuity.js';
import { delegationMessageKind } from './delegation.js';
import { forkMessageKind } from './fork.js';
import { readHestiaNotice } from './hestiaNotice.js';

/**
 * Whether Hestia itself typed `text` into a CLI rather than the person: a
 * handoff's (continuity), a delegation's or a branch line's message, or a
 * notice of Hestia's own (hestiaNotice.ts: a ticket's failed checks,
 * another session's message…). The chat labels them and doesn't count
 * their replies as new (web lib/chat/newReply.ts); a turn they start is
 * no reply to tell the person about (api/src/notifications/index.ts, ADR 0125).
 */
export function isAutomatedMessage(text: string): boolean {
  return !!handoffMessageKind(text) || !!delegationMessageKind(text) || !!forkMessageKind(text) || !!readHestiaNotice(text);
}
