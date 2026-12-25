import type { ConversationDetail } from '../contract/sessions.js';

// A page of a conversation's turns, as a client asks for it on GET
// /sessions/:id/conversations/:conversationId — a long conversation (卡皮扒拉:
// 165 turns, 728 KB) is mostly what nobody scrolls up to:
//   ?last=N               the last N turns (opening a conversation)
//   ?from=I               turn I and every one after (a reply that grew)
//   ?before=I&limit=N     the N turns before turn I (scrolling up)
// The answer says how many turns come before the first one sent
// (olderTurns). Without any of them, every turn, as before.
export const TURN_PAGE_MAX = 200;

function count(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  return Number(value);
}

export function turnPage(detail: ConversationDetail, query: Record<string, unknown>): ConversationDetail {
  const last = count(query.last);
  const from = count(query.from);
  const before = count(query.before);
  if (last === null && from === null && before === null) return detail;
  const turns = detail.turns;
  let start: number;
  let end = turns.length;
  if (from !== null) {
    start = turns.findIndex((turn) => turn.index >= from);
    if (start < 0) start = turns.length;
  } else if (before !== null) {
    end = turns.findIndex((turn) => turn.index >= before);
    if (end < 0) end = turns.length;
    start = Math.max(0, end - Math.min(count(query.limit) ?? 50, TURN_PAGE_MAX));
  } else {
    start = Math.max(0, turns.length - Math.min(Math.max(last ?? 0, 1), TURN_PAGE_MAX));
  }
  return { ...detail, turns: turns.slice(start, end), olderTurns: start };
}
