import type { SpawnStartup } from '../contract/workspace.js';
import { hostScheduler, type ScheduleHandle, type Scheduler } from '../schedule/index.js';
import type { SpawnPorts } from './ports.js';
import { advanceSpawn, BRIEF_GIVE_UP_MS, LAUNCH_GIVE_UP_MS, newStartup, type SpawnAttention } from './startup.js';

// A conversation of the person's own that the app starts for them with its
// first message already given (ModuleHost.sessions.start; the ledger's
// 接著做 on a worktree nobody works in, 工單 Q-T1224): a plain
// session of the project, as 新對話 makes one — no parent, no delegation,
// no branch line — in a folder of the project, its CLI started on the
// chosen profile and then told `message`.
//
// After the session is made (at once, so the caller can bring a ticket
// there and the app can open it), the rest is spawn/startup.ts's steps,
// the ones a delegation's and a branch line's start take: the launch, the
// trust prompt answered — the person asked for this folder to be worked
// in, as a delegation they start does (ADR 0015 決策 4a) — and the message
// typed only into the CLI's input box, read back, the CLI watched through
// its first turn (ADR 0030). Any other screen (sign-in, an update menu) is
// the person's: the chat shows it as for any conversation of theirs.
//
// Stepped on the host's schedule (ADR 0113, pass `own-start.step`) while
// one is starting, and kept in memory — but its message is never let go of
// untyped: a start that stops short of typing it (a screen left to the
// person, no input box in time, the launch failed, its time limit, the
// host stopping) hands it to the host's held messages
// (services/queuedSend.ts): on the session's
// record, shown in the chat with what it waits for, and typed once the CLI
// can take it. Before (2026-12-24), a trust question answered late left the
// conversation empty for good, 「等待對話紀錄…」 on it.

/** How often a start in progress is stepped. */
export const OWN_START_STEP_MS = 2_000;
/** Past this, a start still going is let go of (logged): its conversation stays the person's. */
export const OWN_START_GIVE_UP_MS = LAUNCH_GIVE_UP_MS + BRIEF_GIVE_UP_MS + 60_000;

export type OwnStartPorts = Pick<SpawnPorts, 'readChild' | 'answerTrust' | 'send' | 'checkDelivered' | 'readScreen' | 'answerScreen'> & {
  now(): Date;
  newSessionId(): string;
  /** `folder` resolved when it is one of the project's (a path of it or a worktree of its repos); null otherwise. */
  folderInProject(projectId: string, folder: string): Promise<string | null>;
  /** A plain session of the project in `cwd`, named `alias`: no origin, its folder not added to the project. */
  createSession(input: { sessionId: string; cwd: string; projectId: string; alias: string }): Promise<void>;
  launch(sessionId: string, profileId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Leaves the message with the host's held ones, typed once the CLI can take it. */
  hold(sessionId: string, message: string): Promise<{ ok: true } | { ok: false; code: string }>;
};

export type OwnStartInput = { projectId: string; folder: string; title: string; message: string; profileId: string };
export type OwnStartResult = { ok: true; sessionId: string } | { ok: false; code: 'path_outside_project' | 'session_create_failed'; message: string };

type Running = { sessionId: string; profileId: string; startup: SpawnStartup; message: string; startedAt: number; noted: Set<string> };

export type OwnStarts = {
  start(input: OwnStartInput): Promise<OwnStartResult>;
  /** Steps every start in progress once (the schedule's pass; tests call it). */
  stepAll(): Promise<void>;
  /** The host stops: every message not typed yet is left with the held ones, on record for the next run. */
  handOverAll(): Promise<void>;
  /** The sessions still starting. */
  pending(): string[];
};

/** `scheduler`: what steps the starts in progress (the host's; null: none, a test steps them with stepAll). */
export function createOwnStarts(ports: OwnStartPorts, options: { stepMs?: number; scheduler?: Pick<Scheduler, 'every'> | null } = {}): OwnStarts {
  const running = new Map<string, Running>();
  const stepMs = options.stepMs ?? OWN_START_STEP_MS;
  const scheduler = options.scheduler === undefined ? hostScheduler : options.scheduler;
  let pass: ScheduleHandle | null = null;
  let stepping: Promise<void> | null = null;
  // Stepped by `start` itself right now: the schedule leaves them be.
  const stepAhead = new Set<string>();

  // On the schedule while one is starting, off it once none is.
  function schedule(): void {
    if (!scheduler || pass || running.size === 0) return;
    pass = scheduler.every({
      id: 'own-start.step', everyMs: stepMs,
      async run() {
        await stepAll();
        if (running.size === 0) { pass?.stop(); pass = null; }
      },
    });
  }

  function done(item: Running, line: string | null): void {
    running.delete(item.sessionId);
    if (line) console.warn(`[own-start] ${item.sessionId}: ${line}`);
  }

  /** Done with it, its message left with the held ones unless it was typed (then its delivery is tracked as any send's). */
  async function handOver(item: Running, line: string): Promise<void> {
    if (!running.has(item.sessionId)) return;
    const typed = item.startup.sentAt !== null;
    done(item, typed ? line : `${line}; its first message is held until the CLI can take it`);
    if (typed) return;
    const held = await ports.hold(item.sessionId, item.message);
    if (!held.ok) console.error(`[own-start] ${item.sessionId}: own_start_hold_failed: ${held.code}`);
  }

  async function step(item: Running): Promise<void> {
    const now = ports.now();
    if (now.getTime() - item.startedAt > OWN_START_GIVE_UP_MS) {
      await handOver(item, `still starting after ${Math.round(OWN_START_GIVE_UP_MS / 60_000)} min (stage ${item.startup.stage})`);
      return;
    }
    let stopped: string | null = null;
    await advanceSpawn({ ports, now }, { startup: item.startup, childSessionId: item.sessionId, briefFile: '' }, {
      message: item.message,
      // Made before the start was taken on: these steps are behind it.
      prepare: async () => ({ ok: true }),
      ensureSession: async () => ({ ok: true }),
      async launch() {
        const result = await ports.launch(item.sessionId, item.profileId);
        return result.ok ? result : { ok: false, detail: result.reason };
      },
      trustAllowed: () => true,
      trustAnswered: () => { console.info(`[own-start] ${item.sessionId}: trusted its folder for the person`); },
      failed: (detail) => { stopped = `own_start_failed: ${detail}`; },
      attention(issue: SpawnAttention) {
        // Said once per reason: the chat shows the screen itself.
        if (!item.noted.has(issue.reason)) {
          item.noted.add(issue.reason);
          console.warn(`[own-start] ${item.sessionId}: own_start_attention ${issue.reason}${issue.detail ? `: ${issue.detail}` : ''}`);
        }
        if (issue.final) done(item, null);
        // The person's from here; a CLI that quit is still watched (it may be started again).
        else if (issue.reason !== 'cli_exited') stopped = `own_start_attention ${issue.reason}`;
      },
      gone: () => done(item, 'own_start_gone: its session is gone'),
      briefed: () => done(item, null),
    });
    if (stopped) await handOver(item, stopped);
  }

  async function stepAll(): Promise<void> {
    if (stepping) return;
    stepping = stepEach().finally(() => { stepping = null; });
    await stepping;
  }

  async function stepEach(): Promise<void> {
    for (const item of [...running.values()]) {
      if (stepAhead.has(item.sessionId)) continue;
      try {
        await step(item);
      } catch (err) {
        console.error(`[own-start] ${item.sessionId}: a step failed`, err);
      }
    }
  }

  async function handOverAll(): Promise<void> {
    // A step under way may be typing it right now: only after it.
    await stepping;
    for (const item of [...running.values()]) await handOver(item, 'the host is stopping');
  }

  async function start(input: OwnStartInput): Promise<OwnStartResult> {
    const folder = await ports.folderInProject(input.projectId, input.folder);
    if (!folder) return { ok: false, code: 'path_outside_project', message: 'the folder is not one of the project\'s' };
    const sessionId = ports.newSessionId();
    try {
      await ports.createSession({ sessionId, cwd: folder, projectId: input.projectId, alias: input.title });
    } catch (err) {
      return { ok: false, code: 'session_create_failed', message: (err as Error).message };
    }
    const now = ports.now();
    // The session is made: the steps go on from its launch.
    const startup = { ...newStartup(now.toISOString()), stage: 'launch' as const };
    const item: Running = { sessionId, profileId: input.profileId, startup, message: input.message, startedAt: now.getTime(), noted: new Set<string>() };
    // The launch now, not a tick later (whatever it does is the steps' to
    // tell); only then is it the schedule's, so the two never step it at once.
    running.set(sessionId, item);
    const stepped = step(item).catch((err: unknown) => console.error(`[own-start] ${sessionId}: a step failed`, err));
    stepAhead.add(sessionId);
    await stepped;
    stepAhead.delete(sessionId);
    schedule();
    return { ok: true, sessionId };
  }

  return { start, stepAll, handOverAll, pending: () => [...running.keys()] };
}
