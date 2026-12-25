import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { sshAccessRouter } from '../../src/ssh-access/router.js';
import { onLoopback } from '../loopback-server.js';

// POST /ssh-access/key-check: whether the key's line in authorized_keys
// lets it run commands (contract/sshAccess.ts).
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB+Nh/1mdBbj0I7hdK8Fjs2R7PwuE0nSp53W/r8qClpq';

async function ask(lines: string | null, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: unknown }> {
  const sshDir = path.join(mkdtempSync(path.join(os.tmpdir(), 'hestia-keycheck-')), '.ssh');
  if (lines !== null) {
    mkdirSync(sshDir);
    writeFileSync(path.join(sshDir, 'authorized_keys'), lines);
  }
  const app = express().use(express.json()).use('/ssh-access', sshAccessRouter(() => sshDir));
  const server = await onLoopback(app);
  try {
    const { port } = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port}/ssh-access/key-check`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  } finally {
    server.close();
  }
}

describe('POST /ssh-access/key-check', () => {
  it('a key on a line with no options, or only restrict, can run commands', async () => {
    expect((await ask(`${KEY} me\n`, { publicKey: KEY })).json).toEqual({ runsCommands: true });
    expect((await ask(`restrict,port-forwarding,permitopen="127.0.0.1:4791" ${KEY} me\n`, { publicKey: `${KEY} phone` })).json).toEqual({ runsCommands: true });
  });

  it('a key whose every line has a forced command cannot', async () => {
    expect((await ask(`restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:4791" ${KEY} me\n`, { publicKey: KEY })).json).toEqual({ runsCommands: false });
    expect((await ask(`command="/usr/bin/false" ${KEY} a\n${KEY} b\n`, { publicKey: KEY })).json).toEqual({ runsCommands: true });
  });

  it("can't tell for a key not in the file, or no file", async () => {
    expect((await ask('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther other\n', { publicKey: KEY })).json).toEqual({ runsCommands: null });
    expect((await ask(null, { publicKey: KEY })).json).toEqual({ runsCommands: null });
  });

  // Only the app's own SSH forward asks (it arrives from this computer):
  // from the tailnet or anywhere else it says nothing about the file.
  it('answers only a request from this computer', async () => {
    const relays: Record<string, string>[] = [{ 'X-Forwarded-For': '100.64.0.7' }, { 'Tailscale-Funnel-Request': '?1', 'X-Forwarded-For': '203.0.113.9' }];
    for (const relayed of relays) {
      const res = await ask(`${KEY} me\n`, { publicKey: KEY }, relayed);
      expect(res.status).toBe(404);
      expect(res.json).toMatchObject({ code: 'not_found' });
    }
  });

  it('refuses something that is not a public key', async () => {
    expect((await ask('', { publicKey: 'nope' })).status).toBe(400);
    expect((await ask('', {})).status).toBe(400);
  });
});
