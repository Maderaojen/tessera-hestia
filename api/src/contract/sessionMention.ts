// Calling another 工作階段 from a conversation (ADR 0064 §10): the composer's `@` picks one to look at (去看) or to pass
// a message to (傳話), and a CLI passes one with `hestia session send`. A
// built-in extension, api/src/extensions/session-mention/, with its routes
// under /api/session-mention; GET /meta lists SESSION_MENTION_CAPABILITY
// while it is there.

export const SESSION_MENTION_MODULE_ID = 'session-mention';
export const SESSION_MENTION_CAPABILITY = 'session_mention';
export type SessionMentionCapability = typeof SESSION_MENTION_CAPABILITY;

/** 去看: read the other one's state and turns. 傳話: pass it a message. */
export type SessionMentionMode = 'look' | 'tell';
export const SESSION_MENTION_MODES: readonly SessionMentionMode[] = ['look', 'tell'];

/**
 * POST /session-mention/mention (the user's login only): a message about
 * to be sent from `fromSessionId` names `toSessionId`; answers what its LLM
 * is told after the card's reference. `tell` starts their exchange afresh
 * (the limit below counts from it).
 */
export type SessionMentionRequest = { fromSessionId: string; toSessionId: string; mode: SessionMentionMode };
export type SessionMentionAnswer = { inline: string };

/**
 * POST /session-mention/messages (a login or the local tool token): a
 * message for `toSessionId`'s CLI, typed in once it is idle. Errors:
 * relay_target_not_found, relay_same_session, relay_too_long, relay_limit.
 */
export type SessionMessageRequest = { fromSessionId: string; toSessionId: string; text: string };
/** `already` (ADR 0123, only added): the same message, sent again within repeatWithinMs — the one queued (or typed in) already, nothing more. */
export type SessionMessageAnswer = { id: string; queued: true; already?: true };

export const SESSION_MESSAGE_LIMITS = {
  /** The most a message may say (characters). */
  maxChars: 8000,
  /** Messages between two sessions before they're stopped (3 round trips). */
  perExchange: 6,
  /** An exchange this quiet starts afresh (ms). */
  exchangeQuietMs: 60 * 60 * 1000,
  /**
   * The same text from the same session to the same one, sent again this
   * soon (`agent tell` run again after a time out), is the message sent
   * already (ms; ADR 0123, 工單 Q-T1366).
   */
  repeatWithinMs: 10 * 60 * 1000,
} as const;
