import type { LimitHit } from '../../contract/continuity.js';
import type { PermissionMode } from '../../contract/permissions.js';
import type { CliState } from '../../records/cli-state.js';

// A session's CLI, for a module that acts on it for the user.
// Part of the module host's types: modules reach it through ../types.ts.

/** A session's CLI and the conversation it is on, now (ModuleHost.sessionCli.state). */
export type ModuleCliState = CliState & {
  /** The conversation the CLI is on; null: none. Its launch profile is `profileId`. */
  conversationId: string | null;
  /** The account holding that profile's quota (null: no quota source for it). */
  accountId: string | null;
};

/** What a send came to, for a module that tries again later. */
export type { CliSendOutcome as ModuleSendResult } from '../../records/cli-state.js';

/** What came of putting another CLI in a session (ModuleHost.sessionCli): `reason` is for the person. */
// `replying`: only a reply under way held it back (`unlessReplying`).
export type ModuleCliMove = { ok: true } | { ok: false; reason: string; replying?: true };

/**
 * A session's CLI, for a module that acts on it for the user: a carry-on
 * after a usage limit, a handoff to another account
 * (module-host/session-cli.ts). The lifecycle service's own locks and
 * checks apply (services/transitions.ts, ADR 0109).
 */
export type ModuleSessionCliPort = {
  /** Where it stands; null when the session is gone (or in the trash). */
  state(id: string): Promise<ModuleCliState | null>;
  /** The usage limit its conversation ends on, as the CLI's transcript says; null: none. */
  limitHit(id: string): Promise<{ conversationId: string; hit: LimitHit } | null>;
  /** Stops the reply under way, as the stop button does; nothing when no CLI runs. Throws when the session is gone. */
  interrupt(id: string): Promise<void>;
  /**
   * Ends the running CLI and starts `profileId` in the same tmux, as a
   * new conversation. `expectedConversationId`: only while the session is
   * still on it, checked as the move is claimed. `force`: the CLI is ended
   * by resetting its pane, whatever it was doing. `unlessReplying`: a reply
   * under way is left to end instead of interrupted, the move refused
   * (`replying`). Throws when the session is gone.
   */
  handOff(id: string, profileId: string, options?: { force?: boolean; expectedConversationId?: string; permissionMode?: PermissionMode; unlessReplying?: boolean }): Promise<ModuleCliMove>;
  /** Starts `profileId` in the session's tmux, which has no CLI running (the one taking over quit), as a new conversation. */
  relaunch(id: string, profileId: string, options?: { permissionMode?: PermissionMode }): Promise<ModuleCliMove>;
};
