// Sessions started from another one: branch lines and delegations.
// Part of the module host's types: modules reach it through ../types.ts.

/** What a module asks a branch line to be (ModuleHost.forks.start). */
export type ModuleForkStart = {
  parentSessionId: string;
  title: string;
  instruction: string;
  folder?: string;
  fresh: boolean;
  confirmLowQuota?: boolean;
};

/**
 * A delegation the system starts (ModuleHost.delegations). `ticketWorktree`:
 * the module's word that `folder` is a ticket's worktree it made and
 * recorded, so its CLI's trust prompt there is answered (ADR 0015 決策 4a,
 * 2026-12-13; only added, optional).
 */
export type ModuleDelegationStart = { parentSessionId: string; folder: string; title: string; task: string; profile: string; ticketWorktree?: boolean };

/**
 * Branch lines, started for the user — a module's
 * route that takes only their login (the ledger's 分出去, ADR 0078 §2).
 * Version 4 (2026-11-15, only added; optional: without it a module
 * starts none).
 */
export type ModuleForksPort = {
  /**
   * Starts one from `parentSessionId`, as POST /forks does: its profile,
   * its quota check (`confirmLowQuota` past a low one), its start in the
   * background. `folder` (one of the main line's project) is worked in as
   * it is; `fresh`, a new conversation told only `instruction`'s brief
   * instead of the CLI's own fork. Its session is `childSessionId`, chosen
   * now and registered as the start goes on. A refusal is the engine's
   * (`nothing_to_fork`, `quota_low_confirm`, `path_outside_project`, …).
   */
  start(input: ModuleForkStart): Promise<
    | { ok: true; id: string; childSessionId: string; title: string; memory: 'native' | 'brief' }
    | { ok: false; status: number; code: string; message: string; params?: Record<string, string> }
  >;
};

/**
 * Delegations started for the system, not an LLM nor the user (initiator
 * `system`, ADR 0107): the very start POST /delegations makes
 * (delegation/engine.ts), in `folder` (one of the delegating session's
 * project, worked in as it is), on `profile` — a launch profile's id,
 * or `auto` / `auto:<provider>`: of that CLI's profiles (Claude's for
 * plain `auto`) the one whose account has the most left
 * (account-status/limits.ts mostHeadroom). A refusal is the engine's
 * (`quota_too_low`, `path_outside_project`, `launch_profile_unavailable`,
 * …). Its session is `childSessionId`, chosen now and registered as the
 * start goes on (as a fork's): the caller can bring its ticket there at
 * once. 2026-12-12, only added, optional: without it a module starts none.
 */
export type ModuleDelegationsPort = {
  start(input: ModuleDelegationStart): Promise<
    | { ok: true; id: string; profileId: string; childSessionId: string }
    | { ok: false; code: string; message: string }
  >;
  /** Whether a launch profile with this id is set up on the host (a project's handover choice is checked when it is set). 2026-12-12, only added, optional. */
  profileExists?(id: string): Promise<boolean>;
};
