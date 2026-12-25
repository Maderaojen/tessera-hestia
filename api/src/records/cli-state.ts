import type { TurnPhase } from '../contract/sessions.js';

/** Where a session's CLI stands: what everything that acts on one (a delegation, a branch line, a module's handoff) is told, each adding its own. */
export type CliState = {
  /** The CLI is up (not launching, not ended). */
  running: boolean;
  /** A /clear, a switch or a handoff's relaunch is in progress. */
  switching: boolean;
  phase: TurnPhase | null;
  /** When the last turn's reply was recorded, and when a message was last sent (from the app, or found typed into the terminal). */
  lastTurnAt: string | null;
  lastSentAt: string | null;
  /** The active conversation's launch profile (continuity may hand it to another one in the same tmux). */
  profileId: string | null;
};

/** What came of typing a message into a session's CLI, for what sends one and tries again. */
export type CliSendOutcome =
  | { status: 'sent' }
  // The CLI is waiting on a prompt; try again later.
  | { status: 'blocked'; reason: string }
  | { status: 'failed'; reason: string };
