import type { HostSampler } from '@maderaojen/host-metrics';
import type { HostStatusReport, HostStatusSample } from '../../contract/hostStatus.js';
import type { ModuleScheduledPass } from '../../module-host/types.js';
import { historyPoint } from './report.js';

// Reads the host only while someone looks:
// the first GET starts sampling every `intervalMs` (with a second reading
// right after the first, so CPU use is there at once), each GET keeps it
// going, and `idleStopMs` after the last one it stops and forgets — no
// timer, no reading, nothing kept while nobody has the page open. The
// sampling is a pass on the host's schedule (`every`, ModuleHost.schedule).
// A glance (the status bar's load, every 30 seconds by default) wants one
// reading now, not the page's: it reads twice `startGapMs` apart (CPU use
// is the change between them) and starts nothing; while the page samples,
// it answers from that without reading more or keeping it going (Q-T1268:
// each glance used to keep 2-second sampling going for 10 seconds, ~40
// programs every 30 seconds).

/** Puts a pass on the host's schedule (ModuleHost.schedule's `every`). */
export type ScheduleEvery = (pass: ModuleScheduledPass) => { stop(): void };

export type HostStatusWatchDeps = {
  platform: HostStatusReport['platform'];
  /** Null where the platform has no reader: every GET says so, nothing runs. */
  sampler: HostSampler | null;
  toSample: (snapshot: Awaited<ReturnType<HostSampler['sample']>>) => HostStatusSample | Promise<HostStatusSample>;
  intervalMs: number;
  idleStopMs: number;
  /** How long after the first reading the second is taken. */
  startGapMs: number;
  historyMax: number;
  now?: () => number;
  every: ScheduleEvery;
  wait?: (ms: number) => Promise<void>;
};

export type HostStatusWatch = {
  report(): Promise<HostStatusReport>;
  /** One reading now, keeping nothing sampling (the status bar). */
  glance(): Promise<HostStatusReport>;
  /** Whether it is sampling now. */
  running(): boolean;
  stop(): void;
};

export function createHostStatusWatch(deps: HostStatusWatchDeps): HostStatusWatch {
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let timer: { stop(): void } | null = null;
  let lastAsked = 0;
  let latest: HostStatusSample | null = null;
  let history: HostStatusReport['history'] = [];
  let reading: Promise<void> | null = null;
  let starting: Promise<void> | null = null;
  let glancing: Promise<HostStatusReport> | null = null;

  const take = (): Promise<void> => reading ??= (async () => {
    try {
      const sample = await deps.toSample(await deps.sampler!.sample());
      if (timer === null) return; // stopped meanwhile
      latest = sample;
      history = [...history, historyPoint(sample)].slice(-deps.historyMax);
    } catch (error) {
      console.error('[host-status] reading the host failed', error);
    } finally {
      reading = null;
    }
  })();

  const stop = () => {
    timer?.stop();
    timer = null;
    starting = null;
    latest = null;
    history = [];
    deps.sampler?.reset();
  };

  const tick = () => {
    if (now() - lastAsked > deps.idleStopMs) stop();
    else void take();
  };

  const glanceOnce = async (): Promise<HostStatusReport> => {
    const sampler = deps.sampler!;
    try {
      await sampler.sample();
      await wait(deps.startGapMs);
      const sample = await deps.toSample(await sampler.sample());
      return { platform: deps.platform, intervalMs: deps.intervalMs, latest: sample, history: [] };
    } finally {
      // The next glance starts over; the page, if opened meanwhile, keeps its own.
      if (timer === null) sampler.reset();
    }
  };

  return {
    async glance() {
      if (!deps.sampler) return { platform: deps.platform, intervalMs: deps.intervalMs, latest: null, history: [] };
      if (timer !== null) {
        if (starting) await starting;
        return { platform: deps.platform, intervalMs: deps.intervalMs, latest, history };
      }
      return glancing ??= glanceOnce().finally(() => { glancing = null; });
    },
    async report() {
      lastAsked = now();
      if (deps.sampler && timer === null) {
        timer = deps.every({ id: 'host-status.watch', everyMs: deps.intervalMs, run: tick });
        // A glance under way shares the sampler: let it finish first.
        const glance = glancing;
        starting = (async () => {
          if (glance) await glance.catch(() => undefined);
          await take();
          await wait(deps.startGapMs);
          await take();
        })();
      }
      if (starting) await starting;
      return { platform: deps.platform, intervalMs: deps.intervalMs, latest, history };
    },
    running: () => timer !== null,
    stop,
  };
}
