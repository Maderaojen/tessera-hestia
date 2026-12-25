import { HOST_STATUS_STUCK_WINDOW_HOURS, type HostStuckJob } from '../../contract/hostStatus.js';
import type { ModuleHost, ModuleStuckJob } from '../../module-host/types.js';

// The heavy jobs the host's queue found stuck (ModuleHost.jobs.queue's
// `stuck`, heavy-run's stuck records), as the page shows them: what, why,
// since when, the programs really holding the place and who waits behind
// it — still holding first. Read at most every CACHE_MS however often the
// page asks; undefined where the host doesn't say (no queue, an older one).

const CACHE_MS = 15_000;

export function toStuckJob(job: ModuleStuckJob): HostStuckJob {
  const holders = job.holders.map((pid) => ({ pid, command: job.processes.find((one) => one.pid === pid)?.command ?? '' }));
  return {
    label: job.label, reason: job.reason, startedAt: job.startedAt, detectedAt: job.detectedAt,
    ...(job.lastActivityAt ? { lastActivityAt: job.lastActivityAt } : {}),
    ...(job.endedAt ? { endedAt: job.endedAt } : {}),
    holders, waitingBehind: job.waitingBehind,
    ...(job.resolvedAt ? { resolvedAt: job.resolvedAt } : {}),
  };
}

export function createStuckJobs(jobs: ModuleHost['jobs'], now: () => number = Date.now): () => Promise<HostStuckJob[] | undefined> {
  let cached: { at: number; value: Promise<HostStuckJob[] | undefined> } | null = null;
  const read = async (): Promise<HostStuckJob[] | undefined> => {
    if (!jobs?.queue) return undefined;
    const queue = await jobs.queue(HOST_STATUS_STUCK_WINDOW_HOURS);
    if (!queue.stuck || queue.unread) return undefined;
    return queue.stuck.map(toStuckJob)
      .sort((a, b) => Number(!!a.resolvedAt) - Number(!!b.resolvedAt) || b.detectedAt.localeCompare(a.detectedAt));
  };
  return () => {
    if (!cached || now() - cached.at > CACHE_MS) {
      const value = read().catch((error: unknown) => { console.error('[host-status] reading stuck jobs failed', error); return undefined; });
      cached = { at: now(), value };
    }
    return cached.value;
  };
}
