import { subscribe } from 'node:diagnostics_channel';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import { UPKEEP_CAPABILITY, UPKEEP_MODULE_ID, type UpkeepReport, type UpkeepSample } from '../../contract/upkeep.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { CHORE_INTERVAL_MS, DEFAULT_BUDGET, QUIET_TARGET, RSS_RESTART_SAMPLES, rssRestartMb, SAMPLE_SECONDS, SAMPLES_KEPT } from './budget.js';
import { overMemoryFor, runChores, type ChoreDeps } from './chores.js';
import { Journal } from './journal.js';
import { createUpkeepRouter } from './router.js';
import { nextPace, overBudget, quietCheck, Sampler } from './sampler.js';

// Keeping the host steady is the product's own work (ADR 0048): this built-in module (ADR 0070, on the module
// host's ports) measures what the backend does on the host — its poll
// passes (the host's load.onPollTick),
// the processes it starts (Node's child_process channel), its memory, how
// late its event loop runs, the transcript text it parses — every
// SAMPLE_SECONDS, against one budget (budget.ts), slows the poller while it
// is over budget (the host's load.setPace), clears up after the
// backend once an hour (chores.ts: its log, a purged session's uploads, a
// tmux session nobody records), restarts it before memory runs out, and
// serves the last 15 minutes and the clear-ups at GET /api/upkeep. Taking it
// out (this folder, its line in main.ts) leaves the backend as it was.

export type UpkeepOptions = {
  /** How the backend leaves to be started again (tests replace it). */
  exit?: (code: number) => void;
  choreDeps?: ChoreDeps;
  journalFile?: string;
};

function hostChoreDeps(host: ModuleHost): ChoreDeps {
  return {
    now: () => Date.now(),
    logFile: () => host.platform.serviceLogFile(),
    uploadsDir: host.paths.uploads,
    sessions: () => host.tmux.sessionNames(),
    ownTmux: () => host.tmux.own(),
    isShell: (command) => host.tmux.isShell(command),
    killTmux: (name, socket) => host.tmux.kill(name, socket),
  };
}

export function createUpkeepModule(host: ModuleHost, options: UpkeepOptions = {}): HestiaModule {
  const { load } = host;
  const samples: UpkeepSample[] = [];
  const journal = new Journal(options.journalFile ?? path.join(host.stateDir, 'upkeep', 'journal.jsonl'));
  const report = (): UpkeepReport => ({
    budget: DEFAULT_BUDGET,
    samples: [...samples],
    over: overBudget(samples.at(-1), DEFAULT_BUDGET),
    quiet: quietCheck(samples),
    journal: journal.recent(20),
  });
  const exit = options.exit ?? ((code: number) => process.exit(code));
  return {
    id: UPKEEP_MODULE_ID,
    capabilities: [UPKEEP_CAPABILITY],
    routes: [{ path: '/upkeep', router: createUpkeepRouter(report) }],
    start() {
      void journal.load();
      const sampler = new Sampler(Date.now(), load.transcripts().bytesParsed);
      load.onPollTick((ms, sessions, activity) => sampler.tick(ms, sessions, activity));
      subscribe('child_process', () => sampler.spawn());
      const loop = monitorEventLoopDelay({ resolution: 20 });
      loop.enable();
      let restarting = false;
      let quietOver = false;
      const memoryLine = rssRestartMb(getHeapStatistics().heap_size_limit);
      host.schedule?.every({ id: 'upkeep.sample', everyMs: SAMPLE_SECONDS * 1000, run: () => {
        const memory = process.memoryUsage();
        const transcripts = load.transcripts();
        const sample = sampler.take(Date.now(), {
          transcriptBytesParsed: transcripts.bytesParsed,
          transcriptCacheBytes: transcripts.cachedBytes,
          rssBytes: memory.rss,
          heapBytes: memory.heapUsed,
          eventLoopP99Ms: loop.percentile(99) / 1e6,
        }, load.pace());
        samples.push(sample);
        // Over budget: the poller slows down; within it again: back to normal.
        load.setPace(nextPace(load.pace(), sample, DEFAULT_BUDGET, load.maxPace));
        loop.reset();
        if (samples.length > SAMPLES_KEPT) samples.splice(0, samples.length - SAMPLES_KEPT);
        // A quiet host over its target: said once in the log when it goes over, with what it was measured in.
        const quiet = quietCheck(samples);
        if (quiet.over && !quietOver) {
          const last = samples.slice(-QUIET_TARGET.samples);
          console.warn(`[upkeep] quiet host over its target: ${quiet.spawnsPerMinute} processes a minute over the last ${last.length * SAMPLE_SECONDS} s (target ${QUIET_TARGET.spawnsPerMinuteMax}; ${sample.sessions} sessions, at most ${Math.max(...last.map((one) => one.busySessions ?? 0))} going, ${Math.max(...last.map((one) => one.viewedSessions ?? 0))} on a screen, no terminal view)`);
        }
        quietOver = quiet.over;
        // Before the system kills it for memory: say why, and leave to be started again.
        if (!restarting && overMemoryFor(samples.map((item) => item.rssMb), memoryLine, RSS_RESTART_SAMPLES)) {
          restarting = true;
          console.error(`[upkeep] memory over ${memoryLine} MB for ${RSS_RESTART_SAMPLES * SAMPLE_SECONDS} s (${sample.rssMb} MB): restarting`);
          void journal.add({ at: sample.at, chore: 'memory', removed: [`${sample.rssMb} MB`] }).finally(() => exit(75));
        }
      } });
      const deps = options.choreDeps ?? hostChoreDeps(host);
      const clearUp = async () => {
        for (const result of await runChores(deps)) {
          if (result.removed.length) await journal.add({ at: new Date(deps.now()).toISOString(), chore: result.chore, removed: result.removed });
        }
      };
      // Once soon after starting, then every hour.
      host.schedule?.every({ id: 'upkeep.chores', everyMs: CHORE_INTERVAL_MS, firstAfterMs: 60_000, run: clearUp });
    },
  };
}
