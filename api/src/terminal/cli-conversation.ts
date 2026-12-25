import { stat } from 'node:fs/promises';
import { getLaunchProfileCatalog } from '../launch-profiles/index.js';
import type { LaunchProfile } from '../runtimes/launch-profile.js';
import { hostPlatform } from '../host-platform/index.js';
import * as multiplexer from '../multiplexer/index.js';
import * as registry from '../registry/index.js';
import { runtimeDrivers } from '../runtimes/index.js';
import { snapshotLaunchProfile } from '../runtimes/launch.js';
import type { ErrorCode } from '../contract/errors.js';
import type { TerminalCliConversation, TerminalCliConversations } from '../contract/terminal.js';
import { describeConversation, homesFor } from '../runtimes/move-in.js';
import type { MoveInStrategy, OutsideConversationRef, OutsideIdentity, RuntimeDriver } from '../runtimes/types.js';
import { recordSessionEvent, type SessionEvent } from '../records/session-events.js';
import type { ManagedSession } from '../records/types.js';
import { isTerminalSession } from './session.js';

// A CLI started in a terminal session becomes its conversation (ADR 0080,
// docs/specs/terminal-session.md 「CLI 變成對話」): a poll step for each
// terminal session whose pane runs a CLI. It turns only once the CLI's
// screen has stayed up and it has begun a conversation:
// - the same CLI process seen for HOLD_MS (one gone at once, `claude
//   --version`, never gets that far);
// - the CLI's own adapter tells which conversation that very process holds
//   (`moveIn.findConversation`, the one moving a tmux in uses; Claude's pid
//   file isn't written for `claude -p`'s kind of run, nor before its trust
//   question is answered; Codex's thread lock, or for a plain `codex` the
//   thread its app-server daemon holds for it), and only for sure
//   (`resolved`, within the versions it was verified on), never a guess
//   among candidates;
// - that conversation's transcript has something in it (Claude writes it
//   once the first message is sent).
// Then the record turns, once and never back (registry/index.ts
// becomeConversationFromTerminal). One that fails leaves the terminal as it
// was, logs `terminal_cli_conversation_failed` (with one of
// TerminalCliTurnFailure's codes) and isn't tried again for that process:
// only another CLI process is.
//
// An adapter or a port that throws is never taken for "nothing there"
// silently: what it means for the session stays as before (no conversation
// told, no daemon holding it, the event not written), and the console says
// so once per CLI process with one of TERMINAL_CLI_LOG's codes.
//
// When it can't be told for sure (only candidates, or none, though the
// CLI has begun one: not `notStarted`), the session says so
// (`terminalCliUnresolved`, the DTO's `terminal.cliUnresolved`) and the
// user may pick the conversation (stage 4, capability
// terminal_cli_manual): `candidates` lists what the CLI's adapter found,
// `becomeChosen` turns it the same way, rechecking that the pick is one of
// them and has begun.

/** How long the same CLI process is seen before it counts as staying up. */
export const TERMINAL_CLI_HOLD_MS = 3_000;

export const TERMINAL_CLI_CONVERSATION_FAILED = 'terminal_cli_conversation_failed';

/** Why turning failed, the failed event's detail.code. */
export type TerminalCliTurnFailure = 'profile_unknown' | 'transcript_unreadable' | 'conversation_write_failed';

/** The console's codes for a step that threw, logged once per CLI process. */
export const TERMINAL_CLI_LOG = {
  /** The CLI's adapter couldn't tell which conversation the process holds (findConversation threw). */
  identifyFailed: 'terminal_cli_identify_failed',
  /** The process's arguments couldn't be read; the adapter was asked without them. */
  argsFailed: 'terminal_cli_args_failed',
  /** Whether the CLI's daemon holds the pick couldn't be asked; taken as not. */
  holderFailed: 'terminal_cli_holder_failed',
  /** The session's terminalCliUnresolved couldn't be written. */
  markFailed: 'terminal_cli_mark_failed',
  /** The session event couldn't be written. */
  recordFailed: 'terminal_cli_record_failed',
} as const;
type TerminalCliLogCode = (typeof TERMINAL_CLI_LOG)[keyof typeof TERMINAL_CLI_LOG];

type ResumeStrategy = Extract<MoveInStrategy, { kind: 'resume' }>;

export type TerminalCliPorts = {
  drivers(): readonly RuntimeDriver[];
  profiles(): Promise<LaunchProfile[]>;
  runtimePid(tmuxName: string, driver: RuntimeDriver): Promise<number | null>;
  paneId(tmuxName: string): Promise<string | null>;
  processArgs(pid: number): Promise<string>;
  transcriptBytes(file: string): Promise<number>;
  become(sessionId: string, input: Parameters<typeof registry.becomeConversationFromTerminal>[1]): Promise<ManagedSession | null | undefined>;
  record(event: Omit<SessionEvent, 'at'>): Promise<void>;
  now(): number;
  // Writes the session's terminalCliUnresolved (only called when it changes).
  markUnresolved?(sessionId: string, unresolved: boolean): Promise<void>;
  describe?(driver: RuntimeDriver, ref: OutsideConversationRef): Promise<TerminalCliConversation>;
};

/** The CLI driver whose program is in the pane's foreground, if any is one Hestia knows. */
export function driverFor(drivers: readonly RuntimeDriver[], command: string | null | undefined): RuntimeDriver | null {
  if (!command) return null;
  return drivers.find((driver) => driver.processIdentity.commands.includes(command) || driver.processIdentity.wrappers.includes(command)) ?? null;
}

function resumeStrategy(driver: RuntimeDriver): ResumeStrategy | null {
  return driver.moveIn?.kind === 'resume' ? driver.moveIn : null;
}

/** Why a manual pick couldn't turn the session (an error code of contract/errors.ts). */
export type TerminalCliRefusal = Extract<ErrorCode, 'not_terminal_session' | 'session_dead' | 'terminal_no_cli' | 'terminal_conversation_unknown' | 'terminal_conversation_empty' | 'terminal_cli_conversation_failed'>;

/** A terminal session's CLI and the conversations it may hold, for the manual pick (GET …/terminal/conversations). */
export type TerminalCliCandidates = TerminalCliConversations;

const isUnresolved = (identity: OutsideIdentity | null) => !!identity && identity.status !== 'resolved' && identity.notStarted !== true;

export function createTerminalCliWatch(ports: TerminalCliPorts) {
  // Per terminal session: the CLI process seen and since when, and whether
  // turning it failed (then left alone until another process).
  const seen = new Map<string, { pid: number; since: number; failed: boolean }>();
  // Per terminal session: the CLI process and the codes already logged for it.
  const logged = new Map<string, { pid: number | null; codes: Set<TerminalCliLogCode> }>();

  function warnOnce(session: ManagedSession, pid: number | null, code: TerminalCliLogCode, error: unknown): void {
    let entry = logged.get(session.id);
    if (!entry || entry.pid !== pid) logged.set(session.id, entry = { pid, codes: new Set() });
    if (entry.codes.has(code)) return;
    entry.codes.add(code);
    console.warn(`[terminal] session ${session.id}${pid === null ? '' : ` pid ${pid}`}: ${code}`, error);
  }

  async function record(session: ManagedSession, event: Omit<SessionEvent, 'at'>): Promise<void> {
    await ports.record(event).catch((error: unknown) => warnOnce(session, seen.get(session.id)?.pid ?? null, TERMINAL_CLI_LOG.recordFailed, error));
  }

  async function fail(session: ManagedSession, driver: RuntimeDriver, code: TerminalCliTurnFailure, error?: unknown): Promise<void> {
    console.warn(`[terminal] session ${session.id}: ${driver.runtimeId} did not become its conversation (${code})`, ...(error === undefined ? [] : [error]));
    await record(session, {
      sessionId: session.id, action: 'terminal_cli_conversation', result: TERMINAL_CLI_CONVERSATION_FAILED, source: 'reconcile',
      detail: { runtimeId: driver.runtimeId, code },
    });
  }

  async function markUnresolved(session: ManagedSession, unresolved: boolean): Promise<void> {
    if ((session.terminalCliUnresolved ?? false) === unresolved || !ports.markUnresolved) return;
    await ports.markUnresolved(session.id, unresolved)
      .catch((error: unknown) => warnOnce(session, seen.get(session.id)?.pid ?? null, TERMINAL_CLI_LOG.markFailed, error));
  }

  // The pane's CLI, its process and what its adapter says it holds; null
  // when the foreground isn't a CLI whose conversations can be continued.
  async function inspect(session: ManagedSession): Promise<{ driver: RuntimeDriver; strategy: ResumeStrategy; pid: number } | null> {
    const driver = driverFor(ports.drivers(), session.terminalCommand);
    const strategy = driver && resumeStrategy(driver);
    if (!driver || !strategy) return null;
    const pid = await ports.runtimePid(session.tmuxName, driver);
    return pid === null ? null : { driver, strategy, pid };
  }

  async function identify(session: ManagedSession, cli: { driver: RuntimeDriver; strategy: ResumeStrategy; pid: number }, profiles: LaunchProfile[]) {
    const homes = homesFor(cli.driver, profiles);
    const paneId = await ports.paneId(session.tmuxName);
    if (!homes.length || !paneId) return null;
    const args = await ports.processArgs(cli.pid).catch((error: unknown) => {
      warnOnce(session, cli.pid, TERMINAL_CLI_LOG.argsFailed, error);
      return '';
    });
    // Thrown: told nothing, as when it finds nothing, but said.
    return cli.strategy.findConversation({ pid: cli.pid, paneId, cwd: session.cwd, args, homes }).catch((error: unknown) => {
      warnOnce(session, cli.pid, TERMINAL_CLI_LOG.identifyFailed, error);
      return null;
    });
  }

  // What the CLI may hold, as its adapter told it: the one for sure, or the candidates.
  async function told(session: ManagedSession, cli: { driver: RuntimeDriver; strategy: ResumeStrategy; pid: number }, profiles: LaunchProfile[]) {
    const identity = await identify(session, cli, profiles);
    const refs = !identity ? [] : identity.status === 'resolved' ? [identity.conversation] : identity.candidates;
    return { identity, refs };
  }

  // Turns the session into that conversation (the one write); the code of
  // why not, or null once it turned. A session no longer a running
  // terminal one (gone, ended, in a transition) is 'not_terminal_session'.
  async function turn(
    session: ManagedSession, driver: RuntimeDriver, strategy: ResumeStrategy, profiles: LaunchProfile[],
    conversation: OutsideConversationRef, heldBy: 'daemon' | undefined, how: 'auto' | 'chosen',
  ): Promise<{ ok: true } | { ok: false; code: 'not_terminal_session' | TerminalCliTurnFailure; failed: boolean }> {
    const profile = profiles.find((candidate) => candidate.id === conversation.profileId);
    if (!profile) {
      await fail(session, driver, 'profile_unknown');
      return { ok: false, code: 'profile_unknown', failed: true };
    }
    let turns: Awaited<ReturnType<RuntimeDriver['parseTurns']>>;
    try {
      turns = await driver.parseTurns(conversation.file);
    } catch (error) {
      await fail(session, driver, 'transcript_unreadable', error);
      return { ok: false, code: 'transcript_unreadable', failed: true };
    }
    let changed: ManagedSession | null | undefined;
    try {
      const snapshot = snapshotLaunchProfile(driver, profile);
      changed = await ports.become(session.id, {
        provider: driver.provider,
        runtimeId: driver.runtimeId,
        // Started by the user, not by Hestia: its permissions are the CLI's
        // own. One the CLI's daemon holds is resumed through it, as a
        // moved-in one is (external-tmux/index.ts).
        launchProfile: heldBy === 'daemon' && strategy.resumeLaunch('daemon') === 'daemon' ? { ...snapshot, attach: 'daemon' } : snapshot,
        providerSessionId: conversation.providerSessionId,
        transcriptFile: conversation.file,
        turns,
      });
    } catch (error) {
      await fail(session, driver, 'conversation_write_failed', error);
      return { ok: false, code: 'conversation_write_failed', failed: true };
    }
    if (!changed) return { ok: false, code: 'not_terminal_session', failed: false };
    await record(session, {
      sessionId: session.id, action: 'terminal_cli_conversation', result: 'ok', source: 'reconcile',
      detail: { runtimeId: driver.runtimeId, turns: turns.length, ...(how === 'chosen' ? { chosen: true } : {}) },
    });
    seen.delete(session.id);
    logged.delete(session.id);
    return { ok: true };
  }

  return {
    /** One poll's look at a terminal session; true when it just became a conversation. */
    async check(session: ManagedSession): Promise<boolean> {
      if (!isTerminalSession(session) || session.status === 'dead') {
        seen.delete(session.id);
        logged.delete(session.id);
        return false;
      }
      const cli = await inspect(session);
      if (!cli) {
        seen.delete(session.id);
        await markUnresolved(session, false);
        return false;
      }
      const { driver, strategy, pid } = cli;
      const now = ports.now();
      const known = seen.get(session.id);
      if (!known || known.pid !== pid) {
        seen.set(session.id, { pid, since: now, failed: false });
        await markUnresolved(session, false);
        return false;
      }
      if (known.failed || now - known.since < TERMINAL_CLI_HOLD_MS) return false;

      const profiles = await ports.profiles();
      const identity = await identify(session, cli, profiles);
      // Not told for sure though it has begun one: the user may pick.
      await markUnresolved(session, isUnresolved(identity));
      if (identity?.status !== 'resolved') return false;
      const { conversation } = identity;
      if (await ports.transcriptBytes(conversation.file) <= 0) return false;
      const turned = await turn(session, driver, strategy, profiles, conversation, identity.heldBy, 'auto');
      if (!turned.ok && turned.failed) known.failed = true;
      return turned.ok;
    },

    /** The conversations a terminal session's CLI may hold, for the user to pick one (GET …/terminal/conversations). */
    async candidates(session: ManagedSession): Promise<TerminalCliCandidates | { refused: TerminalCliRefusal }> {
      if (!isTerminalSession(session)) return { refused: 'not_terminal_session' };
      if (session.status === 'dead') return { refused: 'session_dead' };
      const cli = await inspect(session);
      if (!cli) return { refused: 'terminal_no_cli' };
      const { identity, refs } = await told(session, cli, await ports.profiles());
      const describe = ports.describe ?? describeConversation;
      return {
        runtimeId: cli.driver.runtimeId,
        conversations: await Promise.all(refs.map((ref) => describe(cli.driver, ref))),
        notStarted: identity?.status === 'candidates' && identity.notStarted === true,
      };
    },

    /** Turns a terminal session into the conversation the user picked among its CLI's candidates (POST …/terminal/become-conversation). */
    async becomeChosen(session: ManagedSession, providerSessionId: string): Promise<{ ok: true } | { ok: false; refused: TerminalCliRefusal }> {
      if (!isTerminalSession(session)) return { ok: false, refused: 'not_terminal_session' };
      if (session.status === 'dead') return { ok: false, refused: 'session_dead' };
      const cli = await inspect(session);
      if (!cli) return { ok: false, refused: 'terminal_no_cli' };
      const profiles = await ports.profiles();
      const { identity, refs } = await told(session, cli, profiles);
      // Its own record says nothing was sent to it yet: none of the older ones is it.
      if (identity?.status === 'candidates' && identity.notStarted) return { ok: false, refused: 'terminal_conversation_empty' };
      const conversation = refs.find((ref) => ref.providerSessionId.toLowerCase() === providerSessionId.toLowerCase());
      if (!conversation) return { ok: false, refused: 'terminal_conversation_unknown' };
      if (await ports.transcriptBytes(conversation.file) <= 0) return { ok: false, refused: 'terminal_conversation_empty' };
      // A pick among guesses: whether the CLI's daemon holds it is asked (as moving a tmux in does).
      const heldBy = identity?.status === 'resolved'
        ? identity.heldBy
        : await cli.strategy.releaseCheck.holder({ providerSessionId: conversation.providerSessionId, homes: homesFor(cli.driver, profiles), exceptPid: cli.pid })
          .then((holder) => (holder === 'daemon' ? 'daemon' as const : undefined), (error: unknown) => {
            warnOnce(session, cli.pid, TERMINAL_CLI_LOG.holderFailed, error);
            return undefined;
          });
      const turned = await turn(session, cli.driver, cli.strategy, profiles, conversation, heldBy, 'chosen');
      if (turned.ok) return { ok: true };
      return { ok: false, refused: turned.code === 'not_terminal_session' ? 'not_terminal_session' : 'terminal_cli_conversation_failed' };
    },

    forget(sessionId: string): void {
      seen.delete(sessionId);
      logged.delete(sessionId);
    },
  };
}

const watch = createTerminalCliWatch({
  drivers: runtimeDrivers,
  profiles: async () => (await getLaunchProfileCatalog()).profiles,
  runtimePid: (tmuxName, driver) => multiplexer.runtimePid(tmuxName, driver.processIdentity),
  paneId: (tmuxName) => multiplexer.paneId(tmuxName),
  // Throws when the list can't be read: identify says so and asks without them.
  processArgs: async (pid) => (await hostPlatform().processes.list()).find((row) => row.pid === pid)?.args ?? '',
  transcriptBytes: (file) => stat(file).then((info) => info.size, () => 0),
  become: (sessionId, input) => registry.becomeConversationFromTerminal(sessionId, input),
  record: recordSessionEvent,
  now: Date.now,
  markUnresolved: async (sessionId, unresolved) => { await registry.markTerminalCliUnresolved(sessionId, unresolved); },
});

/** The poll step (polling/index.ts): a terminal session whose CLI began a conversation becomes it. */
export async function turnTerminalCliIntoConversation(session: ManagedSession): Promise<void> {
  await watch.check(session);
}

/** The manual pick (routes/terminal.ts): what the CLI may hold, and turning into the one picked. */
export const terminalCliCandidates = (session: ManagedSession) => watch.candidates(session);
export const becomeChosenConversation = (session: ManagedSession, providerSessionId: string) => watch.becomeChosen(session, providerSessionId);
