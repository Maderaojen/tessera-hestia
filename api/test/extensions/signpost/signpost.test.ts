import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSignpostAnswer } from '../../../src/contract/signpost.js';
import { createSignpostModule, sharedSignpostDir } from '../../../src/extensions/signpost/index.js';
import type { Registration } from '../../../src/extensions/signpost/registrations.js';
import { publicAddresses } from '../../../src/server.js';

// One port a machine says where its Hestia installs are at: real listeners on free ports.

const APP = 'tauri://localhost';
let dir: string;
const closing: (() => Promise<unknown>)[] = [];

beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'signpost-')); });
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  await rm(dir, { recursive: true, force: true });
});

const listen = (server: http.Server, port = 0) => new Promise<number>((resolve) => {
  server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
});
async function freePort(): Promise<number> {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}
/** An install's own backend: only its health is asked. */
async function backend(name: string): Promise<{ port: number; stop(): Promise<unknown> }> {
  const server = http.createServer((_req, res) => { res.end(JSON.stringify({ ok: true, name })); });
  const port = await listen(server);
  const stop = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  closing.push(stop);
  return { port, stop };
}

const registration = (name: string, port: number, url: string | null = null): Registration => ({ v: 1, name, port, url, origins: [APP] });

function start(install: Registration, port: number, sharedDir: string | null = dir) {
  let pass: (() => unknown) | null = null;
  const module = createSignpostModule({ schedule: { every: (work) => { pass = work.run; void work.run(); return { wake() {}, stop() {} }; } } }, { sharedDir, install, port });
  module.start!();
  closing.push(() => module.close());
  return { module, again: () => pass?.() };
}

/** fetch won't set Host, so a plain request. */
function ask(port: number, options: { path?: string; host?: string; origin?: string; method?: string } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', agent: false, method: options.method ?? 'GET', path: options.path ?? '/hestia-installs', headers: { host: options.host ?? 'nova.tail1.ts.net:8159', ...(options.origin ? { origin: options.origin } : {}) } }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}
const names = async (port: number) => readSignpostAnswer(JSON.parse((await ask(port)).body))!.map((install) => install.name);

describe('the machine’s signpost', () => {
  it('says where an install is, whatever port it is on', async () => {
    const dev = await backend('hestia-dev');
    const port = await freePort();
    start(registration('hestia-dev', dev.port, 'https://nova.tail1.ts.net:8155'), port);
    await vi.waitFor(async () => expect(JSON.parse((await ask(port)).body)).toEqual({ v: 1, installs: [{ name: 'hestia-dev', port: dev.port, url: 'https://nova.tail1.ts.net:8155' }] }));
  });

  it('answers for every install on the machine, and one takes over when the other stops', async () => {
    const [prod, dev] = [await backend('hestia'), await backend('hestia-dev')];
    const port = await freePort();
    const first = start(registration('hestia', prod.port), port);
    await vi.waitFor(async () => expect(await names(port)).toEqual(['hestia']));
    const second = start(registration('hestia-dev', dev.port), port);
    await vi.waitFor(async () => expect(await names(port)).toEqual(['hestia', 'hestia-dev']));
    await first.module.close();
    await prod.stop();
    await expect(ask(port)).rejects.toThrow();
    second.again();
    await vi.waitFor(async () => expect(await names(port)).toEqual(['hestia-dev']));
  });

  it('leaves out what isn’t running or can’t be read', async () => {
    const dev = await backend('hestia-dev');
    await writeFile(path.join(dir, 'hestia.json'), JSON.stringify(registration('hestia', await freePort())));
    await writeFile(path.join(dir, 'broken.json'), '{');
    const port = await freePort();
    start(registration('hestia-dev', dev.port), port);
    await vi.waitFor(async () => expect(await names(port)).toEqual(['hestia-dev']));
  });

  it('lets only the installs’ own pages read it, and only by this machine’s names', async () => {
    const dev = await backend('hestia-dev');
    const port = await freePort();
    start(registration('hestia-dev', dev.port), port);
    await vi.waitFor(async () => expect(await names(port)).toEqual(['hestia-dev']));
    expect((await ask(port, { origin: APP })).headers['access-control-allow-origin']).toBe(APP);
    expect((await ask(port, { origin: 'https://evil.example' })).headers['access-control-allow-origin']).toBeUndefined();
    expect((await ask(port, { host: 'evil.example' })).status).toBe(403);
    expect((await ask(port, { host: `127.0.0.1:${port}` })).status).toBe(200);
    expect((await ask(port, { path: '/api/sessions' })).status).toBe(404);
    expect((await ask(port, { method: 'POST' })).status).toBe(405);
  });

  it('a backend on a state folder of its own takes no part', async () => {
    expect(sharedSignpostDir('/home/u/.config/madera/hestia-dev', '/home/u/.config/madera')).toBe('/home/u/.config/madera/hestia-installs');
    expect(sharedSignpostDir('/tmp/try-out', '/home/u/.config/madera')).toBeNull();
    const port = await freePort();
    start(registration('hestia', 4791), port, null);
    await expect(ask(port)).rejects.toThrow();
  });
});

describe('where an install says it is (GET /meta addresses)', () => {
  it('is its https address, none otherwise', () => {
    expect(publicAddresses('https://nova.tail1.ts.net:8155/')).toEqual(['https://nova.tail1.ts.net:8155']);
    expect(publicAddresses('http://127.0.0.1:8155')).toEqual([]);
    expect(publicAddresses('')).toEqual([]);
  });
});
