// The find bar over the chat: where
// a query is in one session, every message and how many times, counted as
// contract/textFind.ts finds (the text as shown), and the project's other
// sessions that have it. Optional and removable as a whole: a built-in
// extension (api/src/extensions/conversation-find/) with its route under
// /api/conversation-find; GET /meta lists CONVERSATION_FIND_CAPABILITY
// while it is there. Without it the bar counts what the chat has loaded.

import type { FindPlace } from './textFind.js';

export const CONVERSATION_FIND_MODULE_ID = 'conversation-find';
export const CONVERSATION_FIND_CAPABILITY = 'conversation_find';
export type ConversationFindCapability = typeof CONVERSATION_FIND_CAPABILITY;

/** How many of the project's other sessions an answer names, at most (the most found first). */
export const CONVERSATION_FIND_MAX_OTHERS = 8;

/** GET /conversation-find?q=<query>&sessionId=<session>. */
export type ConversationFindResponse = {
  /** Every message of the session where the query is, in the timeline's order. */
  places: FindPlace[];
  /** How many times in all (the places' counts added). */
  total: number;
  /** The same project's other sessions that have it, the most first, at most CONVERSATION_FIND_MAX_OTHERS. */
  others: { sessionId: string; count: number }[];
  /** How many more of them there are past those. */
  moreSessions: number;
};
