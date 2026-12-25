import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { CpuTimes, HostMetrics, HostSampler, ProcessReading } from '@maderaojen/host-metrics';
import { HOST_STATUS_ALERTS_CAPABILITY, HOST_STATUS_CAPABILITY, HOST_STATUS_IDLE_STOP_MS, HOST_STATUS_IO_CAPABILITY, HOST_STATUS_SESSIONS_CAPABILITY, HOST_STATUS_INTERVAL_MS, HOST_STATUS_TOP, type HostStatusReport, type HostStatusSample } from '../../../src/contract/hostStatus.js';
import { HOST_STATUS_IDLE_CAPABILITY } from '../../../src/contract/hostStatusUsage.js';
import { createHostStatusModule, type HostStatusOptions } from '../../../src/extensions/host-status/index.js';
import { processGroup, type ProcessOwners } from '../../../src/extensions/host-status/report.js';
import { createPaneSessions, type SessionRecord } from '../../../src/extensions/host-status/sessions.js';
import { createStuckJobs } from '../../../src/extensions/host-status/stuck.js';
import { createHostStatusWatch } from '../../../src/extensions/host-status/watch.js';
import type { ModuleStuckJob } from '../../../src/module-host/types.js';
import { stubModuleHost } from '../../support/module-host.js';

const GB = 1024 ** 3;
const owners: ProcessOwners = { hestiaPid: 100, aiNames: new Set(['claude', 'codex']), uid: 501 };

// A machine with one core whose busy time and processes' CPU time grow as
// the clock does, counting what it is asked to read.
function fakeHost() {
  let clock = 1_000_000;
  const reads = { memory: 0, processes: 0 };
  const cpu = (): CpuTimes[] => [{ user: clock / 2, nice: 0, sys: 0, idle: clock / 2, irq: 0 }];
  const processes = (): ProcessReading[] => [
    { pid: 100, name: 'node', uid: 501, rssBytes: 300 * 1024 ** 2, cpuSeconds: clock / 10_000, start: 1 },
    { pid: 200, name: 'claude', uid: 501, ppid: 150, rssBytes: 900 * 1024 ** 2, cpuSeconds: clock / 1_000, start: 1 },
    { pid: 150, name: 'zsh', uid: 501, ppid: 99, rssBytes: 1024, cpuSeconds: 0, start: 1 },
    { pid: 300, name: 'Safari', uid: 501, rssBytes: 100 * 1024 ** 2, cpuSeconds: 1, start: 1 },
    { pid: 1, name: 'launchd', uid: 0, rssBytes: 20 * 1024 ** 2, cpuSeconds: 5, start: 1 },
    ...Array.from({ length: 20 }, (_, index) => ({ pid: 1000 + index, name: `helper${index}`, uid: 0, rssBytes: 1024, cpuSeconds: 0, start: 1 })),
  ];
  const metrics: HostMetrics = {
    platform: 'darwin',
    cpuTimes: cpu,
    memory: async () => { reads.memory += 1; return { totalBytes: 16 * GB, usedBytes: 12 * GB, availableBytes: 4 * GB, cachedBytes: 2 * GB }; },
    swap: async () => ({ totalBytes: 2 * GB, usedBytes: GB }),
    memoryPressure: async () => 'warning' as const,
    disks: async (paths) => [{ paths: [...paths], totalBytes: 500 * GB, usedBytes: 200 * GB, availableBytes: 300 * GB }],
    loadAverage: () => [1.5, 1.2, 1],
    uptimeSeconds: () => 3600,
    thermal: async () => ({ kind: 'pressure', level: 'nominal' }),
    processes: async () => { reads.processes += 1; return processes(); },
    // 1000 bytes in and 250 out per second on en0; 4096 read and 2048 written per second.
    network: async () => [{ name: 'en0', receivedBytes: clock, sentBytes: clock / 4 }],
    diskIo: async () => [{ name: 'APPLE SSD', readBytes: clock * 4.096, writtenBytes: clock * 2.048 }],
  };
  return { metrics, reads, advance: (ms: number) => { clock += ms; }, now: () => clock };
}

// The module with a hand-turned clock and interval: tick() is one interval passing.
function setUp(overrides: HostStatusOptions = {}) {
  const host = fakeHost();
  let tick: (() => void) | null = null;
  const clearInterval = vi.fn(() => { tick = null; });
  const module = createHostStatusModule(stubModuleHost(), {
    metrics: host.metrics, owners,
    disks: [{ path: '/state', role: 'state' }, { path: '/home/me', role: 'home' }],
    // Pane 150 is session s1's.
    paneSessions: { read: async () => new Map([[150, { id: 's1', title: 'app #2' }]]), forget: () => {} },
    alerts: { load: async () => ({ enabled: false }), save: async () => {} },
    now: host.now,
    every: (pass) => { tick = () => { void pass.run(); }; return { stop: clearInterval }; },
    wait: async (ms) => { host.advance(ms); },
    ...overrides,
  });
  const app = express();
  for (const route of module.routes) app.use(`/api${route.path}`, route.router);
  const passes = async (ms: number) => {
    host.advance(ms);
    tick?.();
    // Let the reading the tick started settle.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { module, app, host, passes, sampling: () => tick !== null, clearInterval };
}

describe('host status', () => {
  it('is an extension with its own capability and route', () => {
    const { module } = setUp();
    expect(module.capabilities).toEqual([HOST_STATUS_CAPABILITY, HOST_STATUS_IO_CAPABILITY, HOST_STATUS_SESSIONS_CAPABILITY, HOST_STATUS_IDLE_CAPABILITY, HOST_STATUS_ALERTS_CAPABILITY]);
    expect(module.routes.map((route) => route.path)).toEqual(['/host-status']);
  });

  it('reads nothing until the page asks, then answers with CPU use at once', async () => {
    const { app, host, sampling } = setUp();
    expect(sampling()).toBe(false);
    expect(host.reads.memory).toBe(0);
    const res = await request(app).get('/api/host-status');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const report = res.body as HostStatusReport;
    expect(report).toMatchObject({ platform: 'darwin', intervalMs: HOST_STATUS_INTERVAL_MS });
    // Two readings: the second has the use since the first.
    expect(host.reads.memory).toBe(2);
    expect(report.latest?.cpu).toEqual({ total: 0.5, cores: [0.5] });
    expect(report.latest).toMatchObject({ cores: 1, load: [1.5, 1.2, 1], uptimeSeconds: 3600, thermal: { kind: 'pressure', level: 'nominal' } });
    expect(report.latest?.memory).toMatchObject({ totalBytes: 16 * GB, usedBytes: 12 * GB });
    // macOS's memory pressure, what the app judges swap by there.
    expect(report.latest?.memoryPressure).toBe('warning');
    expect(report.history.map((point) => point.cpu)).toEqual([null, 0.5]);
    expect(report.history.at(-1)?.memory).toBe(0.75);
    expect(sampling()).toBe(true);
  });

  it('reports network and disk throughput since the sample before, in total and each, and in the history', async () => {
    const { app } = setUp();
    const report = (await request(app).get('/api/host-status')).body as HostStatusReport;
    expect(report.latest?.network).toEqual({ receivedBytesPerSecond: 1000, sentBytesPerSecond: 250, interfaces: [{ name: 'en0', receivedBytesPerSecond: 1000, sentBytesPerSecond: 250 }] });
    expect(report.latest?.diskIo).toEqual({ readBytesPerSecond: 4096, writtenBytesPerSecond: 2048, disks: [{ name: 'APPLE SSD', readBytesPerSecond: 4096, writtenBytesPerSecond: 2048 }] });
    // The first reading has no rate yet; macOS has no temperature.
    expect(report.history.map((point) => [point.network, point.diskIo, point.temperature])).toEqual([[null, null, null], [1250, 6144, null]]);
  });

  it('works with a reader that has no throughput (the package before 0.2): null, the rest as usual', async () => {
    const host = fakeHost();
    const { app } = setUp({ metrics: { ...host.metrics, network: undefined, diskIo: undefined } });
    const report = (await request(app).get('/api/host-status')).body as HostStatusReport;
    expect(report.latest).toMatchObject({ network: null, diskIo: null, cores: 1 });
  });

  it('names the disks by what they hold, one entry for a disk holding both', async () => {
    const { app } = setUp();
    const report = (await request(app).get('/api/host-status')).body as HostStatusReport;
    expect(report.latest?.disks).toEqual([{ roles: ['state', 'home'], totalBytes: 500 * GB, usedBytes: 200 * GB, availableBytes: 300 * GB }]);
  });

  it('lists the top processes by CPU and memory, grouped, with program names only', async () => {
    const { app } = setUp();
    const report = (await request(app).get('/api/host-status')).body as HostStatusReport;
    const byCpu = report.latest!.topByCpu!;
    const byMemory = report.latest!.topByMemory!;
    expect(byCpu).toHaveLength(HOST_STATUS_TOP);
    // claude runs in session s1's pane (its parent is the pane's shell); node is in no session.
    expect(byCpu[0]).toEqual({ pid: 200, name: 'claude', group: 'ai', cpuPercent: 100, memoryBytes: 900 * 1024 ** 2, session: { id: 's1', title: 'app #2' } });
    expect(byCpu[1]?.session).toBeNull();
    expect(byCpu[1]).toMatchObject({ pid: 100, group: 'hestia', cpuPercent: 10 });
    expect(byMemory.slice(0, 4).map((process) => [process.name, process.group])).toEqual([['claude', 'ai'], ['node', 'hestia'], ['Safari', 'mine'], ['launchd', 'system']]);
    for (const process of [...byCpu, ...byMemory]) expect(Object.keys(process).sort()).toEqual(['cpuPercent', 'group', 'memoryBytes', 'name', 'pid', 'session']);
  });

  it('keeps sampling while asked, and stops and forgets once nobody asks', async () => {
    const { app, host, passes, sampling, clearInterval } = setUp();
    await request(app).get('/api/host-status');
    await passes(HOST_STATUS_INTERVAL_MS);
    expect(host.reads.memory).toBe(3);
    await request(app).get('/api/host-status');
    await passes(HOST_STATUS_INTERVAL_MS);
    expect(host.reads.memory).toBe(4);
    // Nobody asks for longer than the idle stop.
    const before = host.reads.memory;
    for (let elapsed = 0; elapsed <= HOST_STATUS_IDLE_STOP_MS + HOST_STATUS_INTERVAL_MS; elapsed += HOST_STATUS_INTERVAL_MS) await passes(HOST_STATUS_INTERVAL_MS);
    expect(sampling()).toBe(false);
    expect(clearInterval).toHaveBeenCalledOnce();
    const after = host.reads.memory;
    expect(after - before).toBeLessThanOrEqual(HOST_STATUS_IDLE_STOP_MS / HOST_STATUS_INTERVAL_MS);
    // Opened again: starts over, without the old history.
    const report = (await request(app).get('/api/host-status')).body as HostStatusReport;
    expect(report.history).toHaveLength(2);
    expect(report.history[0]?.cpu).toBeNull();
  });

  it('a glance (the status bar, every 30 seconds) reads twice and leaves nothing sampling', async () => {
    const { app, host, passes, sampling } = setUp();
    const report = (await request(app).get('/api/host-status?glance=1')).body as HostStatusReport;
    expect(host.reads.memory).toBe(2);
    expect(report.latest?.cpu).toEqual({ total: 0.5, cores: [0.5] });
    expect(sampling()).toBe(false);
    // Nothing more until the next glance, which starts over.
    await passes(HOST_STATUS_IDLE_STOP_MS);
    expect(host.reads.memory).toBe(2);
    const again = (await request(app).get('/api/host-status?glance=1')).body as HostStatusReport;
    expect(host.reads.memory).toBe(4);
    expect(again.latest?.cpu?.total).toBe(0.5);
  });

  it('glances at the same moment share one reading', async () => {
    const sample = vi.fn(async () => ({}) as Awaited<ReturnType<HostSampler['sample']>>);
    const watch = createHostStatusWatch({
      platform: 'darwin', sampler: { sample, reset: vi.fn() }, toSample: () => ({}) as HostStatusSample,
      intervalMs: HOST_STATUS_INTERVAL_MS, idleStopMs: HOST_STATUS_IDLE_STOP_MS, startGapMs: 500, historyMax: 10,
      every: () => ({ stop() {} }), wait: async () => {},
    });
    const [first, second] = await Promise.all([watch.glance(), watch.glance()]);
    expect(sample).toHaveBeenCalledTimes(2);
    expect(first).toBe(second);
  });

  it('a glance while the page is open answers from its sampling, without reading more or keeping it going', async () => {
    const { app, host, passes, sampling } = setUp();
    await request(app).get('/api/host-status');
    expect(host.reads.memory).toBe(2);
    const report = (await request(app).get('/api/host-status?glance=1')).body as HostStatusReport;
    expect(host.reads.memory).toBe(2);
    expect(report.history).toHaveLength(2);
    for (let elapsed = 0; elapsed <= HOST_STATUS_IDLE_STOP_MS + HOST_STATUS_INTERVAL_MS; elapsed += HOST_STATUS_INTERVAL_MS) {
      await request(app).get('/api/host-status?glance=1');
      await passes(HOST_STATUS_INTERVAL_MS);
    }
    expect(sampling()).toBe(false);
  });

  it('says so where the host cannot be read, and never starts sampling', async () => {
    const { app, sampling } = setUp({ metrics: null });
    const report = (await request(app).get('/api/host-status')).body as HostStatusReport;
    expect(report).toEqual({ platform: 'unsupported', intervalMs: HOST_STATUS_INTERVAL_MS, latest: null, history: [] });
    expect(sampling()).toBe(false);
  });

  it('shows a part that could not be read as missing, the rest as usual', async () => {
    const host = fakeHost();
    const { app } = setUp({ metrics: { ...host.metrics, processes: async () => { throw new Error('ps failed'); }, memory: async () => { throw new Error('vm_stat failed'); } } });
    const report = (await request(app).get('/api/host-status')).body as HostStatusReport;
    expect(report.latest).toMatchObject({ memory: null, topByCpu: null, topByMemory: null, load: [1.5, 1.2, 1] });
  });
});

describe('which session a pane is', () => {
  const session = (over: Partial<SessionRecord>) => ({ id: 's1', alias: null, autoTitle: null, cwd: '/work/app', sessionNumber: 2, projectId: 'p1', ...over });
  it('titles a session as the app does: its name, else its project or folder and number', async () => {
    const titleOf = async (over: Partial<SessionRecord>, projects = [{ id: 'p1', name: 'Project' }]) => (await createPaneSessions({
      panes: async () => new Map([[150, 's1']]), sessions: async () => [session(over)], projects: async () => projects,
    }).read()).get(150)?.title;
    expect(await titleOf({ alias: 'fix login', autoTitle: 'Login' })).toBe('fix login');
    // The name made from its turns, as the sidebar shows it.
    expect(await titleOf({ autoTitle: 'Login' })).toBe('Login');
    expect(await titleOf({})).toBe('Project #2');
    expect(await titleOf({ sessionNumber: null }, [])).toBe('app #1');
  });
  it('matches pane roots to sessions, and asks tmux again only after a while', async () => {
    let clock = 0;
    // Pane 160 is no session's: the host leaves it out, as it leaves out one of a session it doesn't know.
    const panes = vi.fn(async () => new Map([[150, 's1'], [160, 'gone']]));
    const lookup = createPaneSessions({ panes, sessions: async () => [session({})], projects: async () => [{ id: 'p1', name: 'Project' }], now: () => clock, ttlMs: 30_000 });
    expect([...(await lookup.read()).entries()]).toEqual([[150, { id: 's1', title: 'Project #2' }]]);
    clock = 20_000;
    await lookup.read();
    expect(panes).toHaveBeenCalledOnce();
    clock = 40_000;
    await lookup.read();
    expect(panes).toHaveBeenCalledTimes(2);
  });
});

describe('whose a process is', () => {
  it('is Hestia itself, an AI CLI, the user own program or the system', () => {
    expect(processGroup({ pid: 100, name: 'node', uid: 501 }, owners)).toBe('hestia');
    expect(processGroup({ pid: 7, name: 'codex', uid: 0 }, owners)).toBe('ai');
    expect(processGroup({ pid: 8, name: 'vim', uid: 501 }, owners)).toBe('mine');
    expect(processGroup({ pid: 9, name: 'sshd', uid: 0 }, owners)).toBe('system');
    expect(processGroup({ pid: 9, name: 'sshd', uid: 0 }, { ...owners, uid: null })).toBe('system');
  });
});

describe('stuck heavy jobs on the page', () => {
  const job = (run: string, extra: Partial<ModuleStuckJob> = {}): ModuleStuckJob => ({
    run, label: 'hestia screen catalog', cwd: '/repo/web', reason: 'holder-gone', startedAt: '2026-11-22T01:30:00.000Z', detectedAt: '2026-11-22T13:30:00.000Z',
    registeredPid: 6494, registeredAlive: false, holders: [6885],
    processes: [{ pid: 6990, ppid: 6885, elapsed: '1:00', command: 'headless_shell' }, { pid: 6885, ppid: 1, elapsed: '12:45:30', command: 'node scripts/screen-catalog/generate.mjs' }],
    waitingBehind: ['Maderaojen/tessera-hestia-dev checks 2/2'], evidence: '/state/stuck/x.json', ...extra,
  });

  it('the report carries them, still holding first, each holder with its command; nothing of the record\'s file', async () => {
    const queue = vi.fn(async () => ({ running: [], waiting: [], stuck: [job('freed', { resolvedAt: '2026-11-22T14:00:00.000Z', detectedAt: '2026-11-22T14:00:00.000Z' }), job('held')] }));
    let clock = 0;
    const read = createStuckJobs({ running: async () => [], queue }, () => clock);
    const jobs = await read();
    expect(jobs).toEqual([
      { label: 'hestia screen catalog', reason: 'holder-gone', startedAt: '2026-11-22T01:30:00.000Z', detectedAt: '2026-11-22T13:30:00.000Z', holders: [{ pid: 6885, command: 'node scripts/screen-catalog/generate.mjs' }], waitingBehind: ['Maderaojen/tessera-hestia-dev checks 2/2'] },
      expect.objectContaining({ resolvedAt: '2026-11-22T14:00:00.000Z' }),
    ]);
    // Read again only after a while, however often the page asks.
    await read();
    expect(queue).toHaveBeenCalledTimes(1);
    clock += 20_000;
    await read();
    expect(queue).toHaveBeenCalledTimes(2);
  });

  it('a job left behind: why, and when it ended', async () => {
    const queue = async () => ({ running: [], waiting: [], stuck: [job('left', { reason: 'left-behind', endedAt: '2026-11-22T01:46:40.000Z' })] });
    expect(await createStuckJobs({ running: async () => [], queue })()).toEqual([expect.objectContaining({ reason: 'left-behind', endedAt: '2026-11-22T01:46:40.000Z' })]);
  });

  it('absent where the host doesn\'t say: no queue, an older one, or records it couldn\'t read', async () => {
    expect(await createStuckJobs(undefined)()).toBeUndefined();
    expect(await createStuckJobs({ running: async () => [], queue: async () => ({ running: [], waiting: [] }) })()).toBeUndefined();
    expect(await createStuckJobs({ running: async () => [], queue: async () => ({ running: [], waiting: [], stuck: [], unread: true }) })()).toBeUndefined();
    const { app } = setUp();
    expect((await request(app).get('/api/host-status')).body).not.toHaveProperty('stuck');
  });
});
