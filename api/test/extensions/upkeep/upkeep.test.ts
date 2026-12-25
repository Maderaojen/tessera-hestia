import { execFile } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { promisify } from 'node:util';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpkeepReport, UpkeepSample } from '../../../src/contract/upkeep.js';
import { DEFAULT_BUDGET, QUIET_TARGET, SAMPLE_SECONDS } from '../../../src/extensions/upkeep/budget.js';
import { createUpkeepModule } from '../../../src/extensions/upkeep/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { nextPace, overBudget, quietCheck, Sampler } from '../../../src/extensions/upkeep/sampler.js';
import { POLL_TICK_CHANNEL } from '../../../src/host-load/report.js';

const MB = 1024 * 1024;
const readings = (parsed: number) => ({ transcriptBytesParsed: parsed, transcriptCacheBytes: 3 * MB, rssBytes: 200 * MB, heapBytes: 80 * MB, eventLoopP99Ms: 12.34 });

describe('a sample of the host\'s load', () => {
  it('turns what happened since the last one into averages and rates per minute, then starts over', () => {
    const sampler = new Sampler(0, 5 * MB);
    sampler.tick(100, 13);
    sampler.tick(300, 13);
    for (let i = 0; i < 50; i += 1) sampler.spawn();
    const sample = sampler.take(10_000, readings(7 * MB));
    expect(sample).toEqual({
      at: new Date(10_000).toISOString(), windowSeconds: 10, sessions: 13,
      busySessions: 0, viewedSessions: 0, terminalViews: 0,
      ticks: 2, tickMs: 200, tickMsMax: 300,
      spawnsPerMinute: 300, rssMb: 200, heapMb: 80, eventLoopP99Ms: 12.3,
      transcriptMbPerMinute: 12, transcriptCacheMb: 3, pace: 1,
    });
    expect(sampler.take(20_000, readings(7 * MB))).toMatchObject({ ticks: 0, tickMs: 0, spawnsPerMinute: 0, transcriptMbPerMinute: 0, sessions: 13 });
  });

  // Q-T1268: the conditions a sample was taken in, the most any pass of it saw.
  it('keeps the most sessions going, on a screen and in a terminal view that any pass saw', () => {
    const sampler = new Sampler(0, 0);
    sampler.tick(100, 13, { busy: 2, viewed: 0, terminalViews: 1 });
    sampler.tick(100, 13, { busy: 1, viewed: 1, terminalViews: 0 });
    expect(sampler.take(10_000, readings(0))).toMatchObject({ busySessions: 2, viewedSessions: 1, terminalViews: 1 });
    sampler.tick(100, 13, { busy: 0, viewed: 0, terminalViews: 0 });
    expect(sampler.take(20_000, readings(0))).toMatchObject({ busySessions: 0, viewedSessions: 0, terminalViews: 0 });
  });

  it('names what is over budget', () => {
    const sample = new Sampler(0, 0).take(10_000, { ...readings(0), rssBytes: (DEFAULT_BUDGET.rssMb + 1) * MB });
    expect(overBudget(sample, DEFAULT_BUDGET)).toEqual(['rssMb']);
    expect(overBudget(undefined, DEFAULT_BUDGET)).toEqual([]);
  });
});

// Q-T1268: a dozen sessions, one of them replying, started about 470
// processes a minute and nothing said so (the budget is 900).
describe('a quiet host\'s target', () => {
  const quietSample = (spawnsPerMinute: number, conditions: Partial<UpkeepSample> = {}): UpkeepSample => ({
    ...new Sampler(0, 0).take(10_000, readings(0)), sessions: 13, busySessions: 1, viewedSessions: 0, terminalViews: 0, ticks: 12, spawnsPerMinute, ...conditions,
  });
  const minute = (spawns: number[], conditions: Partial<UpkeepSample> = {}) => spawns.map((one) => quietSample(one, conditions));

  it('is over when a whole minute of quiet samples started more than 150 processes a minute', () => {
    expect(QUIET_TARGET).toEqual({ spawnsPerMinuteMax: 150, busySessionsMax: 1, samples: 6 });
    expect(quietCheck(minute([140, 180, 170, 160, 150, 190]))).toEqual({ ...QUIET_TARGET, quiet: true, spawnsPerMinute: 165, over: true });
    expect(quietCheck(minute([140, 120, 170, 160, 150, 110]))).toEqual({ ...QUIET_TARGET, quiet: true, spawnsPerMinute: 141.7, over: false });
    // Only the last minute counts.
    expect(quietCheck([quietSample(900), ...minute([100, 100, 100, 100, 100, 100])]).over).toBe(false);
  });

  it('says nothing over a minute that was not quiet: two replying, a terminal view open, or too few samples', () => {
    for (const conditions of [{ busySessions: 2 }, { terminalViews: 1 }]) {
      expect(quietCheck([...minute([200, 200, 200, 200, 200]), quietSample(200, conditions)])).toEqual({ ...QUIET_TARGET, quiet: false, spawnsPerMinute: null, over: false });
    }
    expect(quietCheck(minute([400, 400, 400]))).toEqual({ ...QUIET_TARGET, quiet: false, spawnsPerMinute: null, over: false });
    // A sample from a backend that didn't say its conditions isn't quiet.
    const unsaid = minute([400, 400, 400, 400, 400, 400]).map(({ busySessions: _busy, ...rest }) => rest as UpkeepSample);
    expect(quietCheck(unsaid).quiet).toBe(false);
  });
});

describe('holding the poller to the budget', () => {
  const sample = (over: Partial<Record<'tickMs' | 'spawnsPerMinute' | 'eventLoopP99Ms' | 'rssMb', number>>) => ({ ...new Sampler(0, 0).take(10_000, readings(0)), ...over });

  it('slows down while a pass, its processes or the event loop is over budget, up to the maximum', () => {
    expect(nextPace(1, sample({ tickMs: 400 }), DEFAULT_BUDGET, 3)).toBe(1.5);
    expect(nextPace(1.5, sample({ spawnsPerMinute: 2900 }), DEFAULT_BUDGET, 3)).toBe(2);
    expect(nextPace(3, sample({ eventLoopP99Ms: 500 }), DEFAULT_BUDGET, 3)).toBe(3);
  });

  it('comes back toward normal once within budget; memory alone doesn\'t slow it', () => {
    expect(nextPace(2, sample({}), DEFAULT_BUDGET, 3)).toBe(1.75);
    expect(nextPace(1, sample({}), DEFAULT_BUDGET, 3)).toBe(1);
    expect(nextPace(1, sample({ rssMb: 9999 }), DEFAULT_BUDGET, 3)).toBe(1);
  });
});

describe('the upkeep extension', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts the core\'s poll passes and the processes started, and serves the samples at /api/upkeep', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
    const module = createUpkeepModule(createModuleHost());
    expect(module.capabilities).toEqual(['host_upkeep']);
    module.start!();
    channel(POLL_TICK_CHANNEL).publish({ ms: 42, sessions: 3, busy: 1, viewed: 0, terminalViews: 0 });
    await promisify(execFile)('true');
    await vi.advanceTimersByTimeAsync(SAMPLE_SECONDS * 1000);
    const app = express();
    for (const route of module.routes) app.use(`/api${route.path}`, route.router);
    const report = (await request(app).get('/api/upkeep').expect(200)).body as UpkeepReport;
    expect(report.budget).toEqual(DEFAULT_BUDGET);
    expect(report.samples).toHaveLength(1);
    expect(report.samples[0]).toMatchObject({ ticks: 1, tickMs: 42, sessions: 3, busySessions: 1, viewedSessions: 0, terminalViews: 0 });
    // One sample is not yet a minute: nothing said of the target.
    expect(report.quiet).toEqual({ ...QUIET_TARGET, quiet: false, spawnsPerMinute: null, over: false });
    expect(report.samples[0]!.spawnsPerMinute).toBeGreaterThanOrEqual(6);
    expect(Array.isArray(report.over)).toBe(true);
    expect(report.journal).toEqual([]);
  });

  it('restarts the backend before memory runs out: a minute over the line, the reason kept', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'Date'] });
    const { mkdtemp, rm } = await import('node:fs/promises');
    const os = await import('node:os');
    const pathModule = await import('node:path');
    const dir = await mkdtemp(pathModule.join(os.tmpdir(), 'upkeep-memory-'));
    const memory = vi.spyOn(process, 'memoryUsage').mockReturnValue({ rss: 3000 * 1024 * 1024, heapUsed: 0, heapTotal: 0, external: 0, arrayBuffers: 0 });
    const exit = vi.fn();
    const noChores = { now: () => Date.now(), logFile: () => null, uploadsDir: dir, sessions: async () => [], ownTmux: async () => [], isShell: () => false, killTmux: async () => {} };
    const module = createUpkeepModule(createModuleHost(), { exit, journalFile: pathModule.join(dir, 'journal.jsonl'), choreDeps: noChores });
    try {
      module.start!();
      await vi.advanceTimersByTimeAsync(SAMPLE_SECONDS * 1000 * 5);
      expect(exit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(SAMPLE_SECONDS * 1000);
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(75));
      const app = express();
      for (const route of module.routes) app.use(`/api${route.path}`, route.router);
      const report = (await request(app).get('/api/upkeep')).body as UpkeepReport;
      expect(report.journal[0]).toMatchObject({ chore: 'memory', removed: ['3000 MB'] });
    } finally {
      memory.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
