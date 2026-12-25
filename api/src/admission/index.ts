import { createScheduler, hostScheduler, type ScheduleHandle, type Scheduler } from '../schedule/index.js';

// Admission (放行, ADR 0107): something of which only so many may be in
// use at once — a project's ticket worktrees first; later a host's
// delegations (limit_reached) and the nightly runs — and those waiting
// for it, let in as places free. One mechanism, every resource its own
// five facts, none of them kept here:
//
//   the resource and its pools (one per project, say), each pool's
//   capacity (read from its settings), how many hold a place (worked out
//   from what really is, never a count kept beside it), who waits (in
//   order, kept where the resource keeps its records, so a restart loses
//   none), and what admitting one does (the resource's own `admit`).
//
// Level-triggered: each pass reads the five again and admits the first
// `capacity - held` of the line; nothing remembers an earlier pass, so a
// pass missed or run twice changes nothing (each `admit` is safe to run
// again: it does nothing for one already in). A resource wakes it the
// moment a place may have freed (`wake`: a worktree swept or closed, a
// limit raised); besides, every registered resource is gone over every
// ADMISSION_EVERY_MS, for what changed without a wake. Passes of one
// resource never overlap: a wake during one runs another right after.
//
// The driver is the host's one schedule (schedule/index.ts, ADR 0113):
// each resource's pass is a pass on it, woken and gone over the same way as
// every other the backend runs; a module's own level-triggered pass that
// isn't an admission (the ledger's ticket reconciler, ADR 0108) goes
// straight on the schedule (ModuleHost.schedule).

/** One pool of a resource: how many may hold a place, how many do, and who waits, first first (their keys). */
export type AdmissionPool = { key: string; capacity: number; held: number; waiting: readonly string[] };

export type AdmissionResource = {
  /** Its name in the log. */
  id: string;
  /** Every pool with someone waiting, as it is now. */
  pools(): Promise<AdmissionPool[]>;
  /**
   * Lets one in: true when it now holds a place, false when it couldn't
   * (the next in line is tried; a later pass tries it again). Safe to run
   * again for one already in.
   */
  admit(pool: string, waiter: string): Promise<boolean>;
};

export type AdmissionHandle = {
  /** A place may have freed: a pass soon, never in the caller's way. */
  wake(): void;
  unregister(): void;
};

export type Admission = {
  register(resource: AdmissionResource): AdmissionHandle;
  /** One pass over one resource (its id) or all; resolves once done. */
  reconcile(id?: string): Promise<void>;
  stop(): void;
};

/** How often every resource is gone over besides its wakes. */
export const ADMISSION_EVERY_MS = 60_000;

export function createAdmission(options: { everyMs?: number; schedule?: Scheduler } = {}): Admission {
  const everyMs = options.everyMs ?? ADMISSION_EVERY_MS;
  const schedule = options.schedule ?? createScheduler();
  const handles = new Map<string, ScheduleHandle>();

  async function admitPass(resource: AdmissionResource): Promise<void> {
    for (const pool of await resource.pools()) {
      // Each one let in takes a place; one that couldn't be leaves it to the next in line.
      let free = Math.max(0, pool.capacity - pool.held);
      for (const waiter of pool.waiting) {
        if (free <= 0) break;
        try {
          if (await resource.admit(pool.key, waiter)) free -= 1;
        } catch (err) {
          console.error(`[admission] ${resource.id}: admitting ${waiter} (${pool.key}) failed`, err);
        }
      }
    }
  }

  return {
    register(resource) {
      const handle = schedule.every({ id: `admission.${resource.id}`, everyMs, run: () => admitPass(resource) });
      handles.set(resource.id, handle);
      return {
        wake: () => handle.wake(),
        unregister: () => {
          handle.stop();
          if (handles.get(resource.id) === handle) handles.delete(resource.id);
        },
      };
    },
    async reconcile(id) {
      const chosen = id === undefined ? [...handles.values()] : [handles.get(id)].filter((handle): handle is ScheduleHandle => !!handle);
      await Promise.all(chosen.map((handle) => handle.run()));
    },
    stop() {
      for (const handle of handles.values()) handle.stop();
      handles.clear();
    },
  };
}

/** The host's one admission (ModuleHost.admission, module-host/ports.ts), on the host's schedule. */
export const hostAdmission = createAdmission({ schedule: hostScheduler });
