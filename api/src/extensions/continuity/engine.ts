import type { ModuleHost } from '../../module-host/types.js';
import { oneAtATime } from '../../contract/oneAtATime.js';
import { createContinuityActions, type ContinuityActions } from './actions.js';
import { createHandoffDriver } from './handoff-driver.js';
import { createLimitResume } from './limit-resume.js';
import { notifier } from './notify.js';
import type { ContinuityPorts } from './ports.js';
import type { ContinuityStore } from './state.js';

// Carrying a conversation on when its CLI runs low on, or out of, its
// usage limit: wait for the
// reset and carry on, or hand the work to the next profile in the chain.
// Knows nothing of tmux, the registry or any CLI: everything it reads or
// does goes through ContinuityPorts (wired up in wiring.ts), and all it
// keeps is one JSON file, so a restart (every deploy) picks up where it was.

export const SCAN_INTERVAL_MS = 60_000;
// Handoffs move in steps a few seconds apart (a CLI finishing a turn, a
// relaunch landing), so they are advanced more often than the scan.
export const HANDOFF_TICK_MS = 5_000;
// The timer is re-armed at least this often, so a suspended machine or a
// clock change is caught up with.
const MAX_TIMER_MS = 60 * 60_000;

export type Continuity = ContinuityActions & {
  /** Scans, runs what is due and arms its timer; the scan and the handoff steps then go on the host's schedule (ADR 0113; left out: tests call them). */
  start(schedule?: ModuleHost['schedule']): Promise<void>;
  stop(): void;
  // One look at every session: low quota (handoff mode) and new limit hits.
  // Also drops the state of sessions that no longer exist.
  scan(): Promise<void>;
  // Acts on every carry-on that is due. Runs off the timer.
  runDue(): Promise<void>;
  // Moves every handoff in progress one step on.
  advanceHandoffs(): Promise<void>;
};

export function createContinuity(ports: ContinuityPorts, store: ContinuityStore): Continuity {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let passes: { stop(): void }[] = [];
  let running = false;
  // Scans, due carry-ons, handoff steps and API edits all
  // read-modify-write one file; one at a time.
  const serial = oneAtATime();
  const notify = notifier(ports);
  const handoffs = createHandoffDriver(ports, notify);
  const limits = createLimitResume(ports, notify, handoffs);

  async function arm(): Promise<void> {
    if (!running) return;
    if (timer) clearTimeout(timer);
    const state = await store.load();
    const due = Object.values(state.sessions).map((s) => s.pending?.wakeAt).filter((at): at is string => !!at).map(Date.parse);
    const delay = due.length ? Math.max(0, Math.min(...due) - ports.now().getTime()) : MAX_TIMER_MS;
    timer = setTimeout(() => {
      timer = null;
      void runDue().catch((err: unknown) => console.error('[continuity] due run failed', err)).finally(() => void arm());
    }, Math.min(delay, MAX_TIMER_MS));
    timer.unref?.();
  }

  async function scanOnce(): Promise<boolean> {
    const state = await store.load();
    const ids = await ports.listSessionIds();
    let changed = false;
    for (const id of Object.keys(state.sessions)) {
      if (!ids.includes(id)) {
        delete state.sessions[id];
        changed = true;
      }
    }
    // Limits an older version kept here, handed to account-status once.
    for (const [account, { limitedUntil }] of Object.entries(state.accounts)) {
      await ports.recordAccountLimit(account, limitedUntil);
      delete state.accounts[account];
      changed = true;
    }
    for (const id of ids) {
      try {
        if (await handoffs.recoverLost(state, id)) changed = true;
        if (await limits.scanSession(state, id)) changed = true;
      } catch (err) {
        console.error(`[continuity] scan of session ${id} failed`, err);
      }
    }
    if (changed) await store.save(state);
    return changed;
  }

  const scan = () => serial(async () => {
    if (await scanOnce()) await arm();
  });
  const runDue = () => serial(async () => {
    const state = await store.load();
    if (await limits.wakeDue(state)) await store.save(state);
  });
  const advanceHandoffs = () => serial(async () => {
    const state = await store.load();
    if (await handoffs.advanceAll(state)) await store.save(state);
  });

  return {
    ...createContinuityActions({ ports, store, notify, handoffs, serial, arm }),
    async start(schedule) {
      running = true;
      await scan();
      await runDue();
      await arm();
      if (schedule) {
        passes = [
          schedule.every({ id: 'continuity.scan', everyMs: SCAN_INTERVAL_MS, run: scan }),
          schedule.every({ id: 'continuity.handoffs', everyMs: HANDOFF_TICK_MS, run: advanceHandoffs }),
        ];
      }
    },
    stop() {
      running = false;
      if (timer) clearTimeout(timer);
      for (const pass of passes) pass.stop();
      timer = null;
      passes = [];
    },
    scan,
    runDue,
    advanceHandoffs,
  };
}
