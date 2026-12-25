/**
 * The reply being written, before the CLI writes it to its transcript
 * (capability reply_draft). Read off the CLI's
 * screen while a turn is replying: the text as the CLI renders it (plain
 * text, headings and tables already drawn), not markdown. Kept in memory
 * only, never stored. A preview: once the transcript has the same text, a
 * client shows that instead.
 */
export type ReplyDraft = {
  text: string;
  /** Its first lines were off the CLI's screen: only the rest is here. */
  partial: boolean;
  updatedAt: string;
};

/**
 * Sent on GET /sessions/:id/events, only to a stream opened with
 * `include=draft` (a client that knows it): once on connect with what is
 * shown now, then on each change. `draft: null` when there is none (a tool
 * runs, the turn ended, a question is on screen).
 */
export type ReplyDraftEvent = {
  type: 'draft';
  sessionId: string;
  draft: ReplyDraft | null;
};
