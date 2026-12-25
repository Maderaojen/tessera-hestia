import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEV_SERVERS_CAPABILITY, type DevServersReport } from '../../../src/contract/devServers.js';
import { createDevServersModule } from '../../../src/extensions/dev-servers/index.js';
import { probeHttp, schemeOf } from '../../../src/extensions/dev-servers/probe.js';
import type { ModuleHost, ModuleSession } from '../../../src/module-host/types.js';
import type { TailscaleServe } from '../../../src/extensions/dev-servers/tailscale-serve.js';
import { stubModuleHost } from '../../support/module-host.js';
import { fakeTailnet, HOST } from './fake-tailnet.js';

// /api/dev-servers through the module as main.ts mounts it, on a stub host
// (test/support/module-host.ts) whose platform lists made-up listeners.

let root: string;

const session = (id: string, alias: string | null, projectId: string): ModuleSession => ({
  id, alias, autoTitle: null, projectName: 'App', projectId, sessionNumber: 3, cwd: '/work/app', finishedTurns: 0, replying: false, lastActivityAt: '2026-11-11T00:00:00Z',
});

// A request with `x-login: yes` is the user's own login; any other, the local tool token.
const requireLogin: ModuleHost['auth']['requireLogin'] = (req, res, next) => {
  if (req.headers['x-login'] === 'yes') { next(); return; }
  res.status(403).json({ error: 'login_required' });
};

function app(options: { tailnet?: TailscaleServe } = {}) {
  const host = stubModuleHost({
    stateDir: root,
    auth: { requireLogin },
    projects: { exists: async (id) => id === 'p1', list: async () => [{ id: 'p1', name: 'App' }] },
    sessions: { list: async () => [session('s1', null, 'p1')], panes: async () => new Map([[10, 's1']]) },
    runtimes: { processNames: () => ['claude'] },
    platform: {
      processes: async () => [{ pid: 10, ppid: 1, comm: 'zsh', args: 'zsh' }, { pid: 20, ppid: 10, comm: 'node', args: 'node vite' }, { pid: 30, ppid: 1, comm: 'node', args: 'node serve.js' }],
      listening: () => ({
        list: async () => [
          { pid: 20, command: 'node', uid: process.getuid?.() ?? null, address: '127.0.0.1', interface: null, port: 5173 },
          { pid: 30, command: 'node', uid: process.getuid?.() ?? null, address: '127.0.0.1', interface: null, port: 3000 },
        ],
        details: async (pids) => new Map(pids.map((pid) => [pid, { pid, startedAt: null, cwd: '/work/app' }])),
      }),
    },
  });
  const module = createDevServersModule(host, { probe: async () => 'http', lookTtlMs: 0, ...(options.tailnet ? { tailnet: options.tailnet } : {}) });
  const server = express().use(express.json());
  for (const route of module.routes) server.use(route.path, route.router);
  return { module, server };
}

beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'hestia-dev-servers-route-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('/dev-servers', () => {
  it('lists its capability and answers the report, not cached', async () => {
    const { module, server } = app();
    expect(module.capabilities).toEqual([DEV_SERVERS_CAPABILITY]);
    const res = await request(server).get('/dev-servers').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const report = res.body as DevServersReport;
    expect(report.servers.map((entry) => [entry.tier, entry.source?.title])).toEqual([['session', 'App #3']]);
    expect(report.others.map((entry) => entry.key)).toEqual(['30']);
    expect((await request(server).get('/dev-servers?session=other').expect(200)).body.servers).toEqual([]);
  });

  it('adopts, renames, moves and forgets; checks what it is given', async () => {
    const { server } = app();
    await request(server).get('/dev-servers').expect(200);
    for (const body of [{}, { key: '30', name: '', projectId: null }, { key: '30', name: 'x'.repeat(81), projectId: null }]) {
      expect((await request(server).post('/dev-servers/adopt').send(body).expect(400)).body.error).toBe('invalid_request');
    }
    expect((await request(server).post('/dev-servers/adopt').send({ key: '30', name: 'Serve', projectId: 'nope' }).expect(404)).body.error).toBe('not_found');
    expect((await request(server).post('/dev-servers/adopt').send({ key: '99', name: 'Serve', projectId: null }).expect(404)).body.error).toBe('not_found');
    const adopted = (await request(server).post('/dev-servers/adopt').send({ key: '30', name: '  Serve ', projectId: 'p1', sourceSessionId: 's1' }).expect(201)).body;
    expect(adopted).toMatchObject({ tier: 'adopted', name: 'Serve', projectName: 'App', source: { sessionId: 's1' } });
    expect((await request(server).patch(`/dev-servers/${adopted.id}`).send({ name: 'Static' }).expect(200)).body.name).toBe('Static');
    await request(server).patch(`/dev-servers/${adopted.id}`).send({}).expect(400);
    expect((await request(server).patch(`/dev-servers/${adopted.id}`).send({ projectId: null }).expect(200)).body.projectId).toBeNull();
    await request(server).delete(`/dev-servers/${adopted.id}`).expect(200);
    await request(server).delete(`/dev-servers/${adopted.id}`).expect(404);
    await request(server).patch('/dev-servers/nope').send({ name: 'x' }).expect(404);
  });

  it('分享到 tailnet: only the user\'s own login shares; any login stops; refusals carry their code and why', async () => {
    const { tailnet, calls } = fakeTailnet();
    const { server } = app({ tailnet });
    const report = (await request(server).get('/dev-servers').expect(200)).body as DevServersReport;
    expect(report.tailnet).toEqual({ state: 'ready' });
    const id = report.servers[0]!.id;
    // The local tool token (an agent): never opens a port to the tailnet.
    expect((await request(server).post(`/dev-servers/${id}/share`).expect(403)).body.error).toBe('login_required');
    expect(calls).toEqual([]);

    const shared = (await request(server).post(`/dev-servers/${id}/share`).set('x-login', 'yes').expect(201)).body;
    expect(shared.share).toMatchObject({ url: `https://${HOST}:5173/`, httpsPort: 5173 });
    expect(shared.urls).toContainEqual({ url: `https://${HOST}:5173/`, reach: 'tailnet' });
    expect((await request(server).post(`/dev-servers/${id}/share`).set('x-login', 'yes').expect(200)).body.share.httpsPort).toBe(5173);
    // Stopping takes away: the tool token may.
    expect((await request(server).delete(`/dev-servers/${id}/share`).expect(200)).body.share).toBeNull();
    expect((await request(server).delete(`/dev-servers/${id}/share`).expect(404)).body.error).toBe('not_found');
    expect(calls).toEqual(['serve 5173 http://127.0.0.1:5173', 'off 5173']);
    await request(server).post('/dev-servers/nope/share').set('x-login', 'yes').expect(404);
  });

  it('a host without Tailscale says why, and refuses to share', async () => {
    const { server } = app();
    const report = (await request(server).get('/dev-servers').expect(200)).body as DevServersReport;
    expect(report.tailnet).toEqual({ state: 'unavailable', reason: 'not_installed' });
    const refused = (await request(server).post(`/dev-servers/${report.servers[0]!.id}/share`).set('x-login', 'yes').expect(409)).body;
    expect(refused).toMatchObject({ error: 'tailnet_unavailable', params: { reason: 'not_installed' } });
  });

  it('a platform that fails to list answers with a code of its own', async () => {
    const host = stubModuleHost({ stateDir: root, platform: { listening: () => ({ list: async () => { throw new Error('lsof failed'); }, details: async () => new Map() }) } });
    const server = express().use(express.json());
    for (const route of createDevServersModule(host).routes) server.use(route.path, route.router);
    expect((await request(server).get('/dev-servers').expect(500)).body.error).toBe('dev_servers_unreadable');
  });

  it('a command that timed out on a busy host is logged as one line, not a stack', async () => {
    const timedOut = Object.assign(new Error('Command failed: /bin/ps -A -ww -o pid=,args=\n    at genericNodeError'), { cmd: '/bin/ps -A -ww -o pid=,args=', killed: true, signal: 'SIGTERM', code: null });
    const host = stubModuleHost({ stateDir: root, platform: { listening: () => ({ list: async () => { throw timedOut; }, details: async () => new Map() }) } });
    const server = express().use(express.json());
    for (const route of createDevServersModule(host).routes) server.use(route.path, route.router);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect((await request(server).get('/dev-servers').expect(500)).body.error).toBe('dev_servers_unreadable');
      expect(logged.mock.calls).toEqual([['[dev-servers] dev_servers_unreadable: /bin/ps -A -ww -o pid=,args= timed out']]);
    } finally {
      logged.mockRestore();
    }
  });
});

describe('the HTTP probe', () => {
  const servers: (http.Server | net.Server)[] = [];
  afterEach(() => { for (const server of servers.splice(0)) server.close(); });
  const listen = (server: http.Server | net.Server) => new Promise<number>((resolve) => {
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });

  it('an HTTP server is http; a server saying something else or nothing is not; a closed port is not', async () => {
    expect(await probeHttp('127.0.0.1', await listen(http.createServer((_req, res) => res.end('ok'))))).toBe('http');
    expect(await probeHttp('127.0.0.1', await listen(net.createServer((socket) => socket.end('+OK redis\r\n'))))).toBeNull();
    expect(await probeHttp('127.0.0.1', await listen(net.createServer(() => {})))).toBeNull();
    const closed = await listen(net.createServer());
    servers.pop()!.close();
    expect(await probeHttp('127.0.0.1', closed)).toBeNull();
  });

  it('a TLS alert or handshake reads as https', () => {
    expect(schemeOf(Buffer.from([0x15, 0x03, 0x01]))).toBe('https');
    expect(schemeOf(Buffer.from('HTTP/1.1 200 OK'))).toBe('http');
    expect(schemeOf(Buffer.from('SSH-2.0'))).toBeNull();
  });
});
