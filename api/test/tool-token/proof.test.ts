import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from '../cold-load.js';
import { localApi } from '../../src/cli/localApi.js';

// The hestia command and the API, both real, over 127.0.0.1: the command
// sends its token only once the API proved it holds it
// (tool-token/proof.ts); a listener squatting the port meanwhile gets a
// challenge and nothing more.

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

class Failed extends Error {}

let stateDir: string;
let servers: http.Server[] = [];

loadTheAppFirst();

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-tool-proof-'));
  process.env.HESTIA_STATE_DIR = stateDir;
});

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  servers = [];
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

async function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const client = (origin: string, token: string) => localApi({ origin, token, locale: () => 'en-US', fail: (message) => { throw new Failed(message); } });

describe('the hestia command proving the API before sending its token', () => {
  it('works against this install’s API', async () => {
    const auth = await import('../../src/auth/index.js');
    const file = path.join(stateDir, 'cli-token');
    await auth.issueLocalToolToken(file);
    const { createApp } = await import('../../src/server.js');
    const origin = await listen(createApp());
    const token = (await readFile(file, 'utf8')).trim();
    expect(await client(origin, token).call('/projects')).toBeTruthy();
  });

  it('never sends the token to something else on the port', async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    // Answers everything, as an API from before the proof would, or anything listening there.
    const origin = await listen((req, res) => {
      seen.push(req.headers);
      res.setHeader('Content-Type', 'application/json');
      res.end('{"ok":true}');
    });
    const api = client(origin, 'the-real-token');
    await expect(api.call('/projects')).rejects.toThrow(/^tool_api_unverified: /);
    expect(await api.tryCall('/projects')).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    for (const headers of seen) expect(JSON.stringify(headers)).not.toContain('the-real-token');
  });

  it('answers the challenge only for this computer, not a relayed request', async () => {
    const auth = await import('../../src/auth/index.js');
    auth.__setLocalToolTokenForTests('tool-token');
    const { createApp } = await import('../../src/server.js');
    const origin = await listen(createApp());
    const challenge = 'ab'.repeat(16);
    const direct = await fetch(`${origin}/api/health`, { headers: { 'X-Hestia-Tool-Challenge': challenge } });
    expect(direct.headers.get('x-hestia-tool-proof')).toMatch(/^[0-9a-f]{64}$/);
    const relayed = await fetch(`${origin}/api/health`, { headers: { 'X-Hestia-Tool-Challenge': challenge, 'X-Forwarded-For': '100.64.0.7' } });
    expect(relayed.headers.get('x-hestia-tool-proof')).toBeNull();
    auth.__setLocalToolTokenForTests(null);
  });
});
