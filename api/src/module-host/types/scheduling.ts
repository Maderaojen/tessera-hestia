// When a module's work runs: the host's one schedule, and admission to
// what only so many may use at once.
// Part of the module host's types: modules reach it through ../types.ts.

/** A pass on the host's schedule (ModuleHost.schedule): see schedule/index.ts ScheduledPass. */
export type ModuleScheduledPass = { id: string; everyMs: number; firstAfterMs?: number; run(): Promise<unknown> | void };

/** A resource waited for (ModuleHost.admission): see admission/index.ts AdmissionResource. */
export type ModuleAdmissionResource = {
  id: string;
  pools(): Promise<{ key: string; capacity: number; held: number; waiting: readonly string[] }[]>;
  admit(pool: string, waiter: string): Promise<boolean>;
};

/**
 * The host's one schedule (ADR 0113, schedule/index.ts): a pass of the
 * module's own run every `everyMs` (the first `firstAfterMs` after it is
 * registered: 0 at once, left out after the first `everyMs`) and soon
 * after `wake`, never overlapping itself, a failure logged with its `id`,
 * its timers never keeping the process up and all stopped at shutdown.
 * A module's polls go here, not on timers of its own. 2026-12-14, only
 * added, optional.
 */
export type ModuleSchedulePort = {
  every(pass: ModuleScheduledPass): { wake(): void; stop(): void };
};

/**
 * Admission (ADR 0107, admission/index.ts): something only so many may
 * use at once, and those waiting for it let in as places free — the
 * module says each pool's capacity, how many hold a place, who waits (in
 * order) and what letting one in does; the host goes over it whenever
 * `wake` says a place may have freed and every minute besides. 2026-12-12,
 * only added, optional: without it nothing waiting is let in.
 */
export type ModuleAdmissionPort = {
  register(resource: ModuleAdmissionResource): { wake(): void };
};
