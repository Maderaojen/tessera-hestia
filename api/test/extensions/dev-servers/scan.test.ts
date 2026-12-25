import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDevServers, type DevServersDeps, type SessionInfo } from '../../../src/extensions/dev-servers/scan.js';
import { projectOfFolder } from '../../../src/contract/projectFolders.js';
import { devServersStore, STALE_RECORD_MS } from '../../../src/extensions/dev-servers/store.js';
import type { ListenerProcess, ListeningSocket, ProcessEntry } from '../../../src/module-host/types.js';
import { fakeTailnet, HOST } from './fake-tailnet.js';

// One look at the host and its records,
// on a made-up machine: a session's pane at pid 10, the backend at 99.

let root: string;
let file: string;
let sockets: ListeningSocket[];
let processes: ProcessEntry[];
let details: Map<number, ListenerProcess>;
let sessions: SessionInfo[];
let clock: number;
let http: Set<number>;

const sock = (pid: number | null, port: number, address = '127.0.0.1', command: string | null = 'node', uid: number | null = 501): ListeningSocket => ({ pid, command, uid, address, interface: null, port });
const proc = (pid: number, ppid: number, comm: string, args = comm): ProcessEntry => ({ pid, ppid, comm, args });

function servers(extra: Partial<DevServersDeps> = {}) {
  return createDevServers({
    listening: () => ({ list: async () => sockets, details: async (pids) => new Map(pids.flatMap((pid) => (details.has(pid) ? [[pid, details.get(pid)!]] : []))) }),
    processes: async () => processes,
    panes: async () => new Map([[10, 's1']]),
    sessions: async () => sessions,
    projects: async () => [{ id: 'p1', name: 'App' }, { id: 'p2', name: 'Site' }],
    projectOfFolder: async (folder) => projectOfFolder([{ id: 'p1', root: '/work/app', links: [] }, { id: 'p2', root: '/work/site', links: [] }], folder)?.id ?? null,
    store: devServersStore(file),
    self: { pid: 99, port: 4792 },
    uid: 501,
    aiNames: () => ['claude', 'codex'],
    probe: async (_host, port) => (http.has(port) ? 'http' : null),
    now: () => clock,
    lookTtlMs: 0,
    ...extra,
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'hestia-dev-servers-'));
  file = path.join(root, 'dev-servers.json');
  clock = Date.parse('2026-11-11T02:00:00Z');
  sessions = [{ id: 's1', title: 'App #1', projectId: 'p1', cwd: '/work/app' }, { id: 's2', title: 'Site #2', projectId: 'p2', cwd: '/work/site' }];
  processes = [
    proc(10, 1, 'zsh'), proc(11, 10, 'claude'), proc(12, 11, 'zsh'), proc(20, 12, 'node', 'node /work/app/node_modules/.bin/vite --port 5173'),
    proc(30, 1, 'python3', 'python3 -m http.server 8000'), proc(40, 1, 'postgres'), proc(50, 1, 'ControlCenter'), proc(99, 1, 'node'),
  ];
  sockets = [
    sock(20, 5173), sock(20, 5173, '::1'), sock(30, 8000, '*', 'python3'), sock(40, 5432, '127.0.0.1', 'postgres'), sock(50, 7000, '*', 'ControlCe'),
    sock(99, 4792), sock(null, 22, '0.0.0.0', null, 0), sock(60, 3000, '127.0.0.1', 'node', 502),
  ];
  details = new Map([
    [20, { pid: 20, startedAt: '2026-11-11T01:00:00.000Z', cwd: '/work/app' }],
    [30, { pid: 30, startedAt: '2026-11-11T01:30:00.000Z', cwd: '/work/site/public' }],
  ]);
  http = new Set([5173, 8000, 7000]);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('a look', () => {
  it('tier 1 with its session and agent, 其他 with the HTTP leftovers, the rest counted by why', async () => {
    const report = await servers().report();
    expect(report).toMatchObject({ version: 2, supported: true, hidden: { foreign: 2, known: 2, notHttp: 1 } });
    expect(report.servers).toHaveLength(1);
    expect(report.servers[0]).toMatchObject({
      tier: 'session', name: 'vite · app', named: false, running: true, pid: 20, program: 'node', cwd: '/work/app', projectId: 'p1', projectName: 'App',
      ports: [{ port: 5173, address: '::1', exposure: 'loopback' }, { port: 5173, address: '127.0.0.1', exposure: 'loopback' }],
      startedAt: '2026-11-11T01:00:00.000Z',
      source: { sessionId: 's1', title: 'App #1', projectId: 'p1', alive: true, agent: 'claude' },
      urls: [{ url: 'http://localhost:5173/', reach: 'host' }],
    });
    expect(report.others).toEqual([{
      key: '30', pid: 30, program: 'python3', command: 'python3 -m http.server 8000', cwd: '/work/site/public',
      ports: [{ port: 8000, address: '*', exposure: 'all' }], startedAt: '2026-11-11T01:30:00.000Z', suggestedProjectId: 'p2',
      urls: [{ url: 'http://localhost:8000/', reach: 'host' }],
    }]);
  });

  it('records tier 1 on the host, and knows it again after a restart on the same port', async () => {
    const first = (await servers().report()).servers[0]!;
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved.version).toBe(1);
    expect(saved.records[0]).toMatchObject({ id: first.id, tier: 'session', source: { sessionId: 's1', agent: 'claude' } });
    processes = processes.map((entry) => (entry.pid === 20 ? { ...entry, pid: 21 } : entry));
    sockets = sockets.map((entry) => (entry.pid === 20 ? { ...entry, pid: 21 } : entry));
    details.set(21, { pid: 21, startedAt: '2026-11-11T01:50:00.000Z', cwd: '/work/app' });
    const again = (await servers().report()).servers;
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: first.id, pid: 21, startedAt: '2026-11-11T01:50:00.000Z' });
  });

  it('a stopped one stays, not running, linked to its session — and the link says when that session is gone', async () => {
    const id = (await servers().report()).servers[0]!.id;
    sockets = sockets.filter((entry) => entry.pid !== 20);
    sessions = sessions.filter((session) => session.id !== 's1');
    const [server] = (await servers().report()).servers;
    expect(server).toMatchObject({ id, running: false, pid: null, urls: [], source: { sessionId: 's1', title: 'App #1', alive: false } });
  });

  it('only the servers a session started, with ?session', async () => {
    const look = servers();
    expect((await look.report('s1')).servers).toHaveLength(1);
    expect(await look.report('s2')).toMatchObject({ servers: [], others: [] });
  });

  it('tier-1 records nobody named go after a week unseen; named ones stay', async () => {
    const look = servers();
    const id = (await look.report()).servers[0]!.id;
    sockets = sockets.filter((entry) => entry.pid !== 20);
    clock += STALE_RECORD_MS - 1;
    expect((await look.report()).servers).toHaveLength(1);
    clock += 2;
    expect((await look.report()).servers).toEqual([]);
    // Named, it stays however long.
    sockets.push(sock(20, 5173));
    const again = (await look.report()).servers[0]!;
    expect(again.id).not.toBe(id);
    await look.update(again.id, { name: 'App web' });
    sockets = sockets.filter((entry) => entry.pid !== 20);
    clock += STALE_RECORD_MS * 2;
    expect((await look.report()).servers.map((server) => [server.name, server.named, server.running])).toEqual([['App web', true, false]]);
  });

  it('a host without a reader says so', async () => {
    expect(await servers({ listening: () => null }).report()).toMatchObject({ supported: false, servers: [], others: [] });
  });
});

describe('收進來 (tier 3)', () => {
  it('takes one of the others in with a name, a project and a source session, kept per host', async () => {
    const look = servers();
    await look.report();
    const adopted = await look.adopt({ key: '30', name: 'Docs preview', projectId: 'p2', sourceSessionId: 's2' });
    expect(adopted).toMatchObject({ tier: 'adopted', name: 'Docs preview', named: true, running: true, projectName: 'Site', source: { sessionId: 's2', title: 'Site #2', agent: null } });
    const report = await servers().report();
    expect(report.others).toEqual([]);
    expect(report.servers.map((server) => [server.tier, server.name])).toEqual([['adopted', 'Docs preview'], ['session', 'vite · app']]);
    expect(JSON.parse(await readFile(file, 'utf8')).records).toHaveLength(2);
    // Started again later: still the one taken in.
    processes = processes.map((entry) => (entry.pid === 30 ? { ...entry, pid: 31 } : entry));
    sockets = sockets.map((entry) => (entry.pid === 30 ? { ...entry, pid: 31 } : entry));
    details.set(31, { pid: 31, startedAt: '2026-11-11T01:55:00.000Z', cwd: '/work/site/public' });
    expect((await servers().report()).servers.find((server) => server.id === adopted.id)).toMatchObject({ running: true, pid: 31 });
  });

  it('refuses a key not among the others, and forgets on request', async () => {
    const look = servers();
    await look.report();
    await expect(look.adopt({ key: '20', name: 'x', projectId: null })).rejects.toMatchObject({ status: 404 });
    const adopted = await look.adopt({ key: '30', name: 'x', projectId: null });
    await look.forget(adopted.id);
    expect((await look.report()).others.map((other) => other.key)).toEqual(['30']);
    await expect(look.forget(adopted.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe('分享到 tailnet (§6.1)', () => {
  it('serves a running server at its own port number, says so in the report, and stops only its own mapping', async () => {
    const { tailnet, mappings, calls } = fakeTailnet();
    const look = servers({ tailnet });
    const report = await look.report();
    expect(report).toMatchObject({ version: 2, tailnet: { state: 'ready' } });
    const id = report.servers[0]!.id;
    const { server, created } = await look.share(id);
    expect(created).toBe(true);
    expect(calls).toEqual(['serve 5173 http://127.0.0.1:5173']);
    expect(server.share).toMatchObject({ url: `https://${HOST}:5173/`, port: 5173, httpsPort: 5173 });
    expect(server.urls).toEqual([{ url: 'http://localhost:5173/', reach: 'host' }, { url: `https://${HOST}:5173/`, reach: 'tailnet' }]);
    expect(JSON.parse(await readFile(file, 'utf8')).records[0].share).toMatchObject({ httpsPort: 5173, target: 'http://127.0.0.1:5173' });
    // Asked again: the same share.
    expect((await look.share(id)).created).toBe(false);
    expect(calls).toHaveLength(1);
    const after = await look.unshare(id);
    expect(after.share).toBeNull();
    expect(calls).toEqual(['serve 5173 http://127.0.0.1:5173', 'off 5173']);
    expect(mappings).toEqual([{ httpsPort: 8443, host: HOST, proxy: 'http://127.0.0.1:4792' }]);
    await expect(look.unshare(id)).rejects.toMatchObject({ status: 404 });
  });

  it('a port serve already answers on goes to the range; one reached from the network too', async () => {
    const { tailnet, calls } = fakeTailnet({ mappings: [{ httpsPort: 5173, host: HOST, proxy: 'http://127.0.0.1:9999' }] });
    const look = servers({ tailnet });
    await look.share((await look.report()).servers[0]!.id);
    expect(calls).toEqual(['serve 8900 http://127.0.0.1:5173']);
    const adopted = await look.adopt({ key: '30', name: 'Docs', projectId: null });
    await look.share(adopted.id);
    // python3 listens on every address: its own 8000 keeps answering as it did.
    expect(calls[1]).toBe('serve 8901 http://127.0.0.1:8000');
  });

  it('a stopped server keeps its share until stopped; a mapping gone from serve drops the share, never made again', async () => {
    const { tailnet, mappings, calls } = fakeTailnet();
    const look = servers({ tailnet });
    const id = (await look.report()).servers[0]!.id;
    await look.share(id);
    sockets = sockets.filter((entry) => entry.pid !== 20);
    const stopped = (await look.report()).servers[0]!;
    expect(stopped).toMatchObject({ running: false, urls: [], share: { httpsPort: 5173 } });
    // Shared, it stays past the week a tier-1 record nobody named is kept.
    clock += STALE_RECORD_MS * 2;
    expect((await look.report()).servers).toHaveLength(1);
    mappings.splice(mappings.findIndex((entry) => entry.httpsPort === 5173), 1);
    expect((await look.report()).servers[0]?.share ?? null).toBeNull();
    expect(calls).toEqual(['serve 5173 http://127.0.0.1:5173']);
  });

  it('stopping leaves a mapping someone else put on that port; forgetting the record stops its share', async () => {
    const { tailnet, mappings, calls } = fakeTailnet();
    const look = servers({ tailnet });
    const id = (await look.report()).servers[0]!.id;
    await look.share(id);
    await look.forget(id);
    expect(calls).toEqual(['serve 5173 http://127.0.0.1:5173', 'off 5173']);
    const again = (await look.report()).servers[0]!.id;
    await look.share(again);
    // The user's own `tailscale serve --https=5173 …` replaced it: not ours to remove (and the share is dropped on the next look).
    mappings[mappings.length - 1] = { httpsPort: 5173, host: HOST, proxy: 'http://127.0.0.1:7000' };
    calls.length = 0;
    await look.unshare(again).catch(() => undefined);
    expect(calls).toEqual([]);
    expect(mappings.find((entry) => entry.httpsPort === 5173)?.proxy).toBe('http://127.0.0.1:7000');
  });

  it('refuses what it cannot share, with why', async () => {
    const id = (await servers().report()).servers[0]!.id;
    await expect(servers().share(id)).rejects.toMatchObject({ status: 409, code: 'tailnet_unavailable', params: { reason: 'not_installed' } });
    const noHttps = fakeTailnet({ status: { state: 'unavailable', reason: 'no_https', certDomain: null } });
    expect((await servers({ tailnet: noHttps.tailnet }).report()).tailnet).toEqual({ state: 'unavailable', reason: 'no_https' });
    await expect(servers({ tailnet: noHttps.tailnet }).share(id)).rejects.toMatchObject({ code: 'tailnet_unavailable', params: { reason: 'no_https' } });
    const refusing = fakeTailnet({ failServe: true });
    await expect(servers({ tailnet: refusing.tailnet }).share(id)).rejects.toMatchObject({ status: 502, code: 'tailnet_share_failed' });
    expect(JSON.parse(await readFile(file, 'utf8')).records[0].share).toBeNull();
    http.delete(5173);
    await expect(servers({ tailnet: fakeTailnet().tailnet }).share(id)).rejects.toMatchObject({ status: 409, code: 'dev_server_not_web' });
    sockets = sockets.filter((entry) => entry.pid !== 20);
    await expect(servers({ tailnet: fakeTailnet().tailnet }).share(id)).rejects.toMatchObject({ status: 409, code: 'dev_server_not_running' });
    await expect(servers({ tailnet: fakeTailnet().tailnet }).share('nope')).rejects.toMatchObject({ status: 404 });
  });
});

describe('a folder moved or renamed in Hestia', () => {
  it('puts the records\' folders where they are now, counting only when planning', async () => {
    await servers().report();
    const map = (p: string) => (p === '/work/app' || p.startsWith('/work/app/') ? `/work/game${p.slice('/work/app'.length)}` : null);
    const list = servers();
    expect(await list.relocate(map, false)).toBe(1);
    const before = JSON.parse(await readFile(file, 'utf8')) as { records: { cwd: string | null; command: string | null }[] };
    expect(before.records.map((record) => record.cwd)).toEqual(['/work/app']);
    expect(await list.relocate(map, true)).toBe(1);
    const after = JSON.parse(await readFile(file, 'utf8')) as { records: { cwd: string | null; command: string | null }[] };
    expect(after.records.map((record) => record.cwd)).toEqual(['/work/game']);
    // What ran is left as it was seen.
    expect(after.records[0]!.command).toBe(before.records[0]!.command);
  });
});
