// Where a conversation's CLI compacted it:
// near a full context the CLI (Agy, Claude Code) writes a summary and the
// model goes on from that summary, not from the turns before. The app draws
// a line in the chat at each one, the summary a press away. Optional and
// removable as a whole: a built-in module
// (api/src/extensions/conversation-compactions/) with its routes under
// /api/compactions; GET /meta lists CONVERSATION_COMPACTIONS_CAPABILITY
// while it is there.

export const CONVERSATION_COMPACTIONS_MODULE_ID = 'conversation-compactions';
export const CONVERSATION_COMPACTIONS_CAPABILITY = 'conversation_compactions';
export type ConversationCompactionsCapability = typeof CONVERSATION_COMPACTIONS_CAPABILITY;

/**
 * One compaction: when, and whether its summary is still there. `superseded`:
 * the CLI cleared this summary when it wrote a later one (Agy), so only the
 * place is known. `summaryChars`: the summary's length, null when superseded.
 */
export type ConversationCompaction = { id: string; at: string; superseded: boolean; summaryChars: number | null };

/** GET /compactions/:sessionId?conversation=<id>: oldest first; empty for a CLI whose transcript doesn't say. */
export type ConversationCompactionList = { compactions: ConversationCompaction[] };

/** GET /compactions/:sessionId/:compactionId?conversation=<id>: its summary, null when superseded. */
export type ConversationCompactionSummary = { id: string; at: string; summary: string | null };
