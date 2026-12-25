import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessUsage } from '@maderaojen/host-metrics';
import { HOST_STATUS_FILES_CAPABILITY, HOST_STATUS_IDLE_CAPABILITY, type ConversationFilesReport, type IdleSessionsReport } from '../../../src/contract/hostStatusUsage.js';
import { createConversationFiles, measureSessions, nodeSizer, projectsOf, type ConversationFilesDeps, type SessionSizes } from '../../../src/extensions/host-status/files.js';
import { idleSessionsReport, openThreads, recentActivity, type IdleSessionsDeps } from '../../../src/extensions/host-status/idle.js';
import { createHostStatusModule } from '../../../src/extensions/host-status/index.js';
import { sessionUsage } from '../../../src/extensions/host-status/report.js';
import type { ModuleSession, ModuleSessionFiles } from '../../../src/module-host/types.js';
import { stubModuleHost } from '../../support/module-host.js';

const NOW = Date.parse('2026-12-16T12:00:00Z');
const DAY = 24 * 60 * 60_000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const MB = 1024 * 1024;

function session(id: string, overrides: Partial<ModuleSession> = {}): ModuleSession {
  return {
    id, alias: null, autoTitle: `title ${id}`, projectName: 'app', projectId: 'p1', sessionNumber: 1, cwd: '/w/app',
    finishedTurns: 0, replying: false, lastActivityAt: ago(1), ...overrides,
  };
}

function process(pid: number, rssBytes: number, cpuPercent: number | null): ProcessUsage {
  return { pid, name: 'claude', uid: 501, rssBytes, cpuPercent } as ProcessUsage;
}

describe('each session\'s programs together', () => {
  it('adds up every program under a session, leaves out the rest', () => {
    const sessionOf = (pid: number) => (pid < 20 ? { id: 's1', title: 'a' } : pid < 30 ? { id: 's2', title: 'b' } : null);
    expect(sessionUsage([process(10, 100 * MB, 2), process(11, 50 * MB, null), process(20, 10 * MB, null), process(40, 999 * MB, 50)], sessionOf)).toEqual([
      { id: 's1', memoryBytes: 150 * MB, cpuPercent: 2 },
      { id: 's2', memoryBytes: 10 * MB, cpuPercent: null },
    ]);
  });
});

describe('工作階段 (idle sessions)', () => {
  it('keeps the activity times of the days shown, newest first, the last activity among them', () => {
    expect(recentActivity([ago(30), ago(5), null, 'garbage', ago(2)], ago(1), NOW)).toEqual([ago(1), ago(2), ago(5)]);
  });

  function deps(overrides: Partial<IdleSessionsDeps> = {}): IdleSessionsDeps {
    return {
      sessions: async () => [session('s1', { lastActivityAt: ago(12) }), session('s2', { lastActivityAt: ago(0.1), replying: true }), session('closed', { lastActivityAt: ago(40) })],
      open: async () => new Set(['s1', 's2']),
      projects: async () => [{ id: 'p1', name: 'tessera' }],
      provider: async (id) => (id === 's1' ? 'claude' : null),
      turnTimes: async (id) => (id === 's1' ? [ago(13), ago(12)] : []),
      usage: async () => [{ id: 's1', memoryBytes: 420 * MB, cpuPercent: 0 }],
      threads: async () => new Map(),
      now: () => NOW,
      ...overrides,
    };
  }

  it('lists only the open sessions, with what each holds now and when it was active', async () => {
    const report = await idleSessionsReport(deps());
    expect(report).toMatchObject({ version: 1, usage: true, at: new Date(NOW).toISOString() });
    expect(report.sessions.map((row) => row.id)).toEqual(['s1', 's2']);
    expect(report.sessions[0]).toEqual({
      id: 's1', naming: { alias: null, autoTitle: 'title s1', cwd: '/w/app', sessionNumber: 1 }, projectId: 'p1', projectName: 'tessera',
      provider: 'claude', lastActivityAt: ago(12), replying: false, memoryBytes: 420 * MB, cpuPercent: 0, activityAt: [ago(12), ago(13)], threads: [],
    });
    // Read, but none of its programs found: it holds nothing.
    expect(report.sessions[1]).toMatchObject({ memoryBytes: 0, cpuPercent: null, replying: true });
  });

  it('says what each has unfinished, the person\'s move first, a delegation on both ends; unread is not none (Q-T1410)', async () => {
    const ticket = { title: 't', ref: 'Q-T1', project: 'p1', session: 's1' };
    const threads = openThreads(
      [{ ...ticket, id: 'a', waits: 'later' }, { ...ticket, id: 'b', waits: 'ai' }, { ...ticket, id: 'c', waits: 'you' }, { ...ticket, id: 'd', session: null, waits: 'you' }],
      [{ kind: 'delegation', id: 'e', title: 'dig', parentSessionId: 's1', childSessionId: 's2', waits: 'ai' }],
    );
    const report = await idleSessionsReport(deps({ threads: async () => threads }));
    expect(report.sessions.map((row) => row.threads?.map((thread) => thread.id))).toEqual([['c', 'b', 'e', 'a'], ['e']]);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await idleSessionsReport(deps({ threads: async () => { throw new Error('busy'); } }));
    expect(failed.sessions.map((row) => row.threads)).toEqual([null, null]);
    errors.mockRestore();
  });

  it('says so when the programs couldn\'t be read, and still lists the sessions', async () => {
    const report = await idleSessionsReport(deps({ usage: async () => { throw new Error('ps failed'); } }));
    expect(report.usage).toBe(false);
    expect(report.sessions.map((row) => row.memoryBytes)).toEqual([null, null]);
  });
});

describe('對話檔案 (conversation files)', () => {
  let folder: string;
  afterEach(async () => { if (folder) await rm(folder, { recursive: true, force: true }); });

  function files(id: string, overrides: Partial<ModuleSessionFiles> = {}): ModuleSessionFiles {
    return {
      id, projectId: 'p1', alias: null, autoTitle: id, sessionNumber: 1, cwd: '/w', lastActivityAt: ago(1), trashed: false,
      recordBytes: 100, uploads: path.join(folder ?? '/none', 'uploads', id), transcripts: [], ...overrides,
    };
  }

  it('measures each transcript with the folder beside it, the uploads, and counts a shared file once', async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'hestia-files-'));
    const transcript = path.join(folder, 'claude', 'abc.jsonl');
    await mkdir(path.join(folder, 'claude', 'abc', 'subagents'), { recursive: true });
    await writeFile(transcript, 'x'.repeat(1000));
    await writeFile(path.join(folder, 'claude', 'abc', 'subagents', 'agent-1.jsonl'), 'y'.repeat(300));
    await mkdir(path.join(folder, 'uploads', 's1', 'u'), { recursive: true });
    await writeFile(path.join(folder, 'uploads', 's1', 'a.png'), 'z'.repeat(50));
    await writeFile(path.join(folder, 'uploads', 's1', 'u', 'b.pdf'), 'z'.repeat(25));
    const claude = { provider: 'claude', file: transcript, folders: [path.join(folder, 'claude', 'abc')] };
    const measured = await measureSessions([
      files('s1', { transcripts: [claude, { provider: 'codex', file: path.join(folder, 'missing.jsonl'), folders: [] }] }),
      files('s2', { transcripts: [claude] }),
    ], nodeSizer());
    expect(measured.map(({ transcripts, uploads, records }) => ({ transcripts, uploads, records }))).toEqual([
      { transcripts: [{ provider: 'claude', bytes: 1300 }, { provider: 'codex', bytes: 0 }], uploads: 75, records: 100 },
      { transcripts: [{ provider: 'claude', bytes: 0 }], uploads: 0, records: 100 },
    ]);
  });

  it('adds up each project by kind, its biggest conversations first, a gone project\'s apart', () => {
    const measured: SessionSizes[] = [
      { session: files('a'), transcripts: [{ provider: 'claude', bytes: 3000 }], uploads: 400, records: 100 },
      { session: files('b', { trashed: true }), transcripts: [{ provider: 'codex', bytes: 600 }, { provider: 'claude', bytes: 100 }], uploads: 0, records: 50 },
      { session: files('c', { projectId: 'gone' }), transcripts: [{ provider: 'agy', bytes: 10 }], uploads: 0, records: 5 },
      { session: files('d', { projectId: 'p2' }), transcripts: [], uploads: 0, records: 0 },
    ];
    const projects = projectsOf(measured, [{ id: 'p1', name: 'tessera' }, { id: 'p2', name: 'empty' }]);
    expect(projects.map((project) => [project.id, project.name, project.conversations, project.bytes])).toEqual([
      ['p1', 'tessera', 2, 4250],
      ['', null, 1, 15],
    ]);
    expect(projects[0]!.parts).toEqual([
      { kind: 'transcript', provider: 'claude', bytes: 3100 },
      { kind: 'transcript', provider: 'codex', bytes: 600 },
      { kind: 'uploads', provider: null, bytes: 400 },
      { kind: 'records', provider: null, bytes: 150 },
    ]);
    expect(projects[0]!.largest.map((entry) => [entry.sessionId, entry.bytes, entry.trashed])).toEqual([['a', 3500, false], ['b', 750, true]]);
  });

  it('counts in the background: counting first, then the count kept, counted again once old', async () => {
    let clock = NOW;
    let reads = 0;
    const deps: ConversationFilesDeps = {
      sessions: async () => { reads += 1; return [files('a')]; },
      projects: async () => [{ id: 'p1', name: 'tessera' }],
      diskAvailable: async () => 5000,
      sizer: { file: async () => 0, folder: async () => 0 },
      now: () => clock,
      keepMs: 1000,
    };
    const count = createConversationFiles(deps);
    expect(count.report()).toMatchObject({ version: 1, state: 'counting', projects: [] });
    await count.counting();
    expect(count.report()).toMatchObject({ state: 'ready', refreshing: false, bytes: 100, diskAvailableBytes: 5000, at: new Date(NOW).toISOString() });
    expect(reads).toBe(1);
    clock += 2000;
    expect(count.report()).toMatchObject({ state: 'ready', refreshing: true, bytes: 100 });
    await count.counting();
    expect(reads).toBe(2);
  });

  it('says a first count failed, and tries again only a while later', async () => {
    let clock = NOW;
    let reads = 0;
    const count = createConversationFiles({
      sessions: async () => { reads += 1; throw new Error('registry unreadable'); },
      projects: async () => [], diskAvailable: async () => null, now: () => clock,
    });
    count.report();
    await count.counting();
    expect(count.report().state).toBe('failed');
    expect(reads).toBe(1);
    clock += 61_000;
    expect(count.report().state).toBe('counting');
    await count.counting();
    expect(reads).toBe(2);
  });
});

describe('the routes', () => {
  function app(options: Parameters<typeof createHostStatusModule>[1]) {
    const module = createHostStatusModule(stubModuleHost(), { metrics: null, alerts: { load: async () => ({ enabled: false }), save: async () => {} }, ...options });
    const server = express();
    for (const route of module.routes) server.use(`/api${route.path}`, route.router);
    return { module, server };
  }

  it('GET /sessions answers the open sessions; listed in the capabilities', async () => {
    const { module, server } = app({
      idle: { sessions: async () => [session('s1')], open: async () => new Set(['s1']), usage: async () => null, now: () => NOW },
      files: null,
    });
    expect(module.capabilities).toContain(HOST_STATUS_IDLE_CAPABILITY);
    expect(module.capabilities).not.toContain(HOST_STATUS_FILES_CAPABILITY);
    const response = await request(server).get('/api/host-status/sessions').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.body as IdleSessionsReport;
    expect(body.sessions.map((row) => row.id)).toEqual(['s1']);
    expect(body.usage).toBe(false);
    // No 對話檔案 on a host whose core doesn't say where the files are.
    await request(server).get('/api/host-status/files').expect(404);
  });

  it('GET /files answers at once, counting first, then the count', async () => {
    const files: ConversationFilesDeps = {
      sessions: async () => [], projects: async () => [], diskAvailable: async () => 1, sizer: { file: async () => 0, folder: async () => 0 },
    };
    const { module, server } = app({ files });
    expect(module.capabilities).toContain(HOST_STATUS_FILES_CAPABILITY);
    const first = (await request(server).get('/api/host-status/files').expect(200)).body as ConversationFilesReport;
    expect(first.state).toBe('counting');
    await vi.waitFor(async () => {
      const second = (await request(server).get('/api/host-status/files').expect(200)).body as ConversationFilesReport;
      expect(second.state).toBe('ready');
    });
    const second = (await request(server).get('/api/host-status/files').expect(200)).body as ConversationFilesReport;
    expect(second).toMatchObject({ version: 1, state: 'ready', bytes: 0, diskAvailableBytes: 1, projects: [] });
  });
});
