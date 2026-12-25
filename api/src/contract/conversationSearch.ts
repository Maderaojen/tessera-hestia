// Finding conversations by what they are about, not only by their words, on
// the AI-assist account. Optional and removable as a whole: a built-in
// extension (api/src/extensions/conversation-search/) with its route under
// /api/conversation-search; GET /meta lists CONVERSATION_SEARCH_CAPABILITY
// while it is there. It reads the conversations themselves, never their
// recaps.

export const CONVERSATION_SEARCH_MODULE_ID = 'conversation-search';
export const CONVERSATION_SEARCH_CAPABILITY = 'conversation_search';
export type ConversationSearchCapability = typeof CONVERSATION_SEARCH_CAPABILITY;

/** A question's length, in characters (code points), at most. */
export const CONVERSATION_SEARCH_MAX_QUERY = 500;
/** How many conversations an answer has, at most. */
export const CONVERSATION_SEARCH_MAX_RESULTS = 8;

/** POST /conversation-search/query. `sessionId` keeps to that session (⌘⇧F in a chat). */
export type ConversationSearchRequest = { text: string; sessionId?: string };

/**
 * One conversation found: the place in it that fits best (a message of a
 * turn, as GET /sessions/search's hits point at one), what is said there,
 * and in a sentence why it fits.
 */
export type ConversationSearchResult = {
  sessionId: string;
  conversationId: string;
  turnIndex: number;
  part: 'user' | 'followUp' | 'assistant';
  followUpIndex: number | null;
  at: string | null;
  snippet: string;
  reason: string;
};

/** Best first; `keywords`, what it looked for. */
export type ConversationSearchResponse = { results: ConversationSearchResult[]; keywords: string[] };
