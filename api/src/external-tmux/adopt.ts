import { randomUUID } from 'node:crypto';
import type {
  AdoptionStatus, AdoptionStep, AdoptRequest, ExternalPaneRef, ExternalProjectChoice, ExternalTmuxErrorCode,
} from '../contract/externalTmux.js';
import type { OutsideConversationRef, ResumeAttach } from '../runtimes/types.js';
import { scanOne, type ScanDeps, type ScannedPane } from './scan.js';
import type { ExternalServer } from './servers.js';

// Moving a pane's conversation into Hestia, step by step, as one job the
// dialog follows (GET /external-tmux/adoptions/:id). Nothing here ever
// closes the old pane or kills a process: the old CLI is ended through its
// own verified exit (or by the user), and the move only goes on once its
// process is gone and no other process holds the conversation — two CLIs
// on one conversation would write over each other. Jobs live in memory: a
// restart forgets them, and since every step looks at the pane again
// first, asking again is safe.

export const EXIT_TIMEOUT_MS = 15_000;
export const USER_EXIT_TIMEOUT_MS = 10 * 60_000;
const EXIT_POLL_MS = 250;
const USER_POLL_MS = 1_000;
const RELEASE_POLL_MS = 2_000;
// Finished jobs are kept this long for the dialog to read.
const KEEP_FINISHED_MS = 10 * 60_000;
const DEFAULT_SUBMIT_DELAY_MS = 100;
// After the cancel key: how long to look for the CLI's input box again.
const RESTORE_LOOKS = 8;
const RESTORE_POLL_MS = 250;

export type ContinueResult =
  | { ok: true; sessionId: string }
  | { ok: false; sessionId: string | null; code: string; message: string; params?: Record<string, string> };

export type AdoptPorts = {
  scan: ScanDeps;
  resolveServer(name: string): Promise<ExternalServer | null>;
  alive(pid: number): boolean;
  sleep(ms: number): Promise<void>;
  now(): number;
  // Opens the Hestia session for the conversation and starts resuming it.
  continueInHestia(input: { pane: ScannedPane; ref: OutsideConversationRef; project: ExternalProjectChoice; attach: ResumeAttach }): Promise<ContinueResult>;
};

type Job = AdoptionStatus & { paneKey: string; cancelled: boolean; finishedAt: number | null };

export class AdoptError extends Error {
  constructor(readonly code: ExternalTmuxErrorCode, message: string, readonly params: Record<string, string> = {}) { super(message); }
}

const paneKeyOf = (ref: ExternalPaneRef) => `${ref.server}\u0000${ref.paneId}\u0000${ref.panePid}`;

/** The conversation a request asks to continue, if the pane runs it (or offers it as a candidate). */
export function chosenConversation(pane: ScannedPane, providerSessionId: string): OutsideConversationRef | null {
  const id = providerSessionId.toLowerCase();
  const identity = pane.identity;
  if (!identity) return null;
  const refs = identity.status === 'resolved' ? [identity.conversation] : identity.candidates;
  return refs.find((ref) => ref.providerSessionId.toLowerCase() === id) ?? null;
}

export function createAdoptions(ports: AdoptPorts) {
  const jobs = new Map<string, Job>();
  const byPane = new Map<string, string>();

  function forgetOld(): void {
    const now = ports.now();
    for (const [id, job] of jobs) {
      if (job.finishedAt !== null && now - job.finishedAt > KEEP_FINISHED_MS) {
        jobs.delete(id);
        if (byPane.get(job.paneKey) === id) byPane.delete(job.paneKey);
      }
    }
  }

  const view = ({ id, step, sessionId, error }: Job): AdoptionStatus => ({ id, step, sessionId, error });

  function finish(job: Job, step: AdoptionStep, error: AdoptionStatus['error'] = null): void {
    job.step = step;
    job.error = error;
    job.finishedAt = ports.now();
    if (byPane.get(job.paneKey) === job.id) byPane.delete(job.paneKey);
  }

  async function look(server: ExternalServer, ref: ExternalPaneRef): Promise<ScannedPane> {
    const pane = await scanOne(ports.scan, server, ref);
    if (!pane) throw new AdoptError('adopt_pane_changed', 'this pane has changed; refresh the list');
    return pane;
  }

  // Waits for `done` up to `timeoutMs`; false on timeout or cancel.
  async function waitFor(job: Job, done: () => Promise<boolean> | boolean, timeoutMs: number, pollMs: number): Promise<boolean> {
    const deadline = ports.now() + timeoutMs;
    for (;;) {
      if (job.cancelled) return false;
      if (await done()) return true;
      if (ports.now() >= deadline) return false;
      await ports.sleep(pollMs);
    }
  }

  /** Sends the CLI's verified exit, once, right after seeing it idle at an empty input box. */
  async function sendExit(server: ExternalServer, ref: ExternalPaneRef, cliPid: number): Promise<void> {
    const pane = await look(server, ref);
    const { driver, strategy } = pane;
    if (!driver || !strategy || pane.cliPid !== cliPid) throw new AdoptError('adopt_pane_changed', 'this pane has changed; refresh the list');
    const cli = driver.label;
    const activity = pane.pane.activity ?? 'unknown';
    const plan = strategy.exitPlan(activity);
    if (plan.by === 'user') {
      if (activity === 'input') throw new AdoptError('adopt_input_not_empty', 'the input box holds unsent text', { cli });
      throw new AdoptError('adopt_not_ready', 'the CLI is not idle', { cli });
    }
    const target = ['-t', ref.paneId];
    if (plan.by === 'text') {
      await ports.scan.run(pane.socketPath, ['send-keys', ...target, '-l', plan.text]);
      await ports.sleep(driver.submitDelayMs ?? DEFAULT_SUBMIT_DELAY_MS);
      await ports.scan.run(pane.socketPath, ['send-keys', ...target, 'Enter']);
    } else {
      await ports.scan.run(pane.socketPath, ['send-keys', ...target, plan.key]);
    }
  }

  async function capture(pane: ScannedPane, paneId: string): Promise<string | null> {
    return ports.scan.run(pane.socketPath, ['capture-pane', '-p', '-t', paneId]).catch(() => null);
  }

  /**
   * After Hestia's exit: what may come up instead of the CLI ending is its
   * question on exit while background work runs. It is answered only with
   * "stop" when the user asked for that (by its digit, once); anything else
   * — no consent, an option or screen this build doesn't know, a CLI that
   * still hasn't ended — is left with the CLI's cancel key, so the pane is
   * never left stuck on a screen Hestia caused, and the move fails saying why.
   */
  async function awaitExit(pane: ScannedPane, paneId: string, cliPid: number, stopBackgroundWork: boolean): Promise<void> {
    const driver = pane.driver!;
    const cli = driver.label;
    const deadline = ports.now() + EXIT_TIMEOUT_MS;
    let answered = false;
    for (;;) {
      if (!ports.alive(cliPid)) return;
      const screen = await capture(pane, paneId);
      const menu = screen === null ? null : driver.exitConfirm?.read(screen) ?? null;
      if (menu && !answered) {
        const stop = menu.kind === 'recognised' ? menu.options.find((option) => option.choice === 'stop') : undefined;
        if (stopBackgroundWork && stop) {
          await ports.scan.run(pane.socketPath, ['send-keys', '-t', paneId, '-l', String(stop.number)]);
          answered = true;
        } else {
          await restore(pane, paneId, cliPid);
          if (menu.kind === 'unrecognised') throw new AdoptError('adopt_exit_menu_unknown', 'the CLI asked something on exit this build does not know; left it', { cli });
          throw new AdoptError('adopt_background_work', 'the CLI runs background work its exit would stop; left it running', { cli, ...(menu.items.length ? { count: String(menu.items.length) } : {}) });
        }
      } else if (menu && answered) {
        // Still asking after its answer: not what was verified.
        await restore(pane, paneId, cliPid);
        throw new AdoptError('adopt_exit_menu_unknown', 'the CLI kept asking on exit; left it', { cli });
      }
      if (ports.now() >= deadline) {
        await restore(pane, paneId, cliPid);
        throw new AdoptError('adopt_exit_timeout', 'the old CLI did not end; nothing was opened', { cli });
      }
      await ports.sleep(EXIT_POLL_MS);
    }
  }

  /** Leaves whatever Hestia's exit brought up with the CLI's cancel key, and checks the CLI is back at its input box. */
  async function restore(pane: ScannedPane, paneId: string, cliPid: number): Promise<void> {
    const driver = pane.driver!;
    if (!ports.alive(cliPid)) return;
    const atInput = (screen: string | null) => screen !== null && !!driver.readInputReady?.(screen) && !driver.exitConfirm?.read(screen);
    if (atInput(await capture(pane, paneId))) return;
    await ports.scan.run(pane.socketPath, ['send-keys', '-t', paneId, driver.exitConfirm?.cancelKey ?? 'Escape']).catch(() => '');
    for (let i = 0; i < RESTORE_LOOKS; i += 1) {
      await ports.sleep(RESTORE_POLL_MS);
      if (!ports.alive(cliPid) || atInput(await capture(pane, paneId))) return;
    }
    throw new AdoptError('adopt_pane_not_restored', 'the CLI neither ended nor came back to its input box', { cli: driver.label });
  }

  async function run(job: Job, server: ExternalServer, request: AdoptRequest, pane: ScannedPane, conversation: OutsideConversationRef): Promise<void> {
    const cliPid = pane.cliPid!;
    const cli = pane.driver!.label;
    if (request.exit === 'hestia') {
      job.step = 'exiting';
      await sendExit(server, request, cliPid);
      await awaitExit(pane, request.paneId, cliPid, request.stopBackgroundWork === true);
    } else {
      job.step = 'waiting_user';
      if (!(await waitFor(job, () => !ports.alive(cliPid), USER_EXIT_TIMEOUT_MS, USER_POLL_MS))) {
        if (job.cancelled) return finish(job, 'cancelled');
        throw new AdoptError('adopt_exit_timeout', 'the old CLI did not end; nothing was opened', { cli });
      }
    }
    job.step = 'releasing';
    const strategy = pane.strategy!;
    // Who still holds it once the old CLI is gone decides how the resume
    // starts: a holder it goes through (Codex's daemon) carries the thread
    // on and is the only writer; any other has to let go first.
    let attach: ResumeAttach = 'embedded';
    const released = await waitFor(job, async () => {
      const holder = await strategy.releaseCheck.holder({ providerSessionId: conversation.providerSessionId, homes: pane.homes }).catch(() => null);
      attach = strategy.resumeLaunch(holder);
      return holder === 'none' || holder === null || (holder === 'daemon' && attach === 'daemon');
    }, strategy.releaseCheck.timeoutMs, RELEASE_POLL_MS);
    if (!released) {
      if (job.cancelled) return finish(job, 'cancelled');
      throw new AdoptError('adopt_conversation_held', 'the conversation is still open in another process');
    }
    if (job.cancelled) return finish(job, 'cancelled');
    job.step = 'launching';
    const project = 'projectId' in request ? { projectId: request.projectId } : { projectName: request.projectName };
    const result = await ports.continueInHestia({ pane, ref: conversation, project, attach });
    job.sessionId = result.sessionId;
    if (result.ok) return finish(job, 'done');
    finish(job, 'failed', { code: result.code, message: result.message, ...(result.params ? { params: result.params } : {}) });
  }

  return {
    /** Starts a move; refuses at once what can be told before anything is done. */
    async start(request: AdoptRequest): Promise<AdoptionStatus> {
      forgetOld();
      const key = paneKeyOf(request);
      if (byPane.has(key)) throw new AdoptError('adopt_in_progress', 'this pane is already being moved');
      const server = await ports.resolveServer(request.server);
      if (!server) throw new AdoptError('adopt_pane_changed', 'no such tmux server');
      const pane = await look(server, request);
      const driver = pane.driver;
      const cli = driver?.label ?? pane.pane.command;
      if (!pane.pane.adopt.ok) throw new AdoptError(pane.pane.adopt.code, 'this pane cannot be moved in', { cli });
      if (!driver || !pane.strategy || pane.cliPid === null) throw new AdoptError('adopt_not_supported', 'no CLI process found in this pane', { cli });
      const conversation = chosenConversation(pane, request.providerSessionId);
      if (!conversation) throw new AdoptError('adopt_conversation_unknown', 'this pane has no such conversation');
      if (request.exit === 'hestia' && pane.pane.backgroundWork && request.stopBackgroundWork !== true) {
        const count = pane.pane.backgroundWork.count;
        throw new AdoptError('adopt_background_work', 'the CLI runs background work its exit would stop', { cli, ...(count !== null ? { count: String(count) } : {}) });
      }
      if (request.exit === 'hestia' && pane.strategy.exitPlan(pane.pane.activity ?? 'unknown').by === 'user') {
        if (pane.pane.activity === 'input') throw new AdoptError('adopt_input_not_empty', 'the input box holds unsent text', { cli });
        throw new AdoptError('adopt_not_ready', 'the CLI is not idle', { cli });
      }
      const job: Job = { id: randomUUID(), step: request.exit === 'hestia' ? 'exiting' : 'waiting_user', sessionId: null, error: null, paneKey: key, cancelled: false, finishedAt: null };
      jobs.set(job.id, job);
      byPane.set(key, job.id);
      void run(job, server, request, pane, conversation).catch((error: unknown) => {
        const known = error instanceof AdoptError;
        if (!known) console.error('[external-tmux] moving a pane in failed', error);
        finish(job, 'failed', known
          ? { code: error.code, message: error.message, ...(Object.keys(error.params).length ? { params: error.params } : {}) }
          : { code: 'internal_error', message: 'moving the pane in failed' });
      });
      return view(job);
    },
    status(id: string): AdoptionStatus | null {
      const job = jobs.get(id);
      return job ? view(job) : null;
    },
    /** Stops waiting; only before the Hestia session is opened. */
    cancel(id: string): AdoptionStatus | null {
      const job = jobs.get(id);
      if (!job) return null;
      if (job.finishedAt === null && job.step !== 'launching') job.cancelled = true;
      return view(job);
    },
  };
}

export type Adoptions = ReturnType<typeof createAdoptions>;
