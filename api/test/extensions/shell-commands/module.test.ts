import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { ShellRunEvent } from '../../../src/contract/shellRuns.js';
import { createShellCommandsModule } from '../../../src/extensions/shell-commands/index.js';
import { sendError } from '../../../src/http/errors.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import type { ModuleHost, ModuleOutgoingSend, StreamSink } from '../../../src/module-host/types.js';
import { apiMeta } from '../../../src/routes/meta.js';

// The shell-commands module as the core sees it: which sends it takes, its
// capability, its routes and its live stream.
function setUp() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hestia-shell-module-'));
  const host = { stateDir: dir, sessions: { recorded: async (id: string) => id === 's1' }, http: { sendError } } as unknown as ModuleHost;
  const module = createShellCommandsModule(host);
  const route = module.routes[0]!;
  const app = express().use(route.path, route.router);
  const send = (text: string, bangUnrecorded: boolean): ModuleOutgoingSend => ({
    sessionId: 's1', conversationId: 'c1', text, runtimeId: bangUnrecorded ? 'agy' : 'claude-code', bangUnrecorded,
    environment: async () => ({ cwd: dir, env: { PATH: process.env.PATH, SHELL: '/bin/sh' } }),
  });
  return { module, route, app, send };
}

// Opens the live stream as the core would, collecting what it sends.
async function openStream(route: ReturnType<typeof setUp>['route'], query: Record<string, unknown>) {
  const events: ShellRunEvent[] = [];
  let close: () => void = () => {};
  const sink: StreamSink = { send: (data) => events.push(data as ShellRunEvent), end: () => {}, onClose: (listener) => { close = listener; } };
  const refusal = await route.liveStreams!['/events']!({ params: {}, query }, () => sink);
  return { events, refusal, close: () => close() };
}

describe('the shell-commands module', () => {
  it('declares shell_runs only while loaded', () => {
    expect(apiMeta([createShellCommandsModule(createModuleHost())]).capabilities).toContain('shell_runs');
    expect(apiMeta().capabilities).not.toContain('shell_runs');
  });

  it('takes a `!` command only for a CLI that doesn\'t record it', async () => {
    const { module, send } = setUp();
    expect(await module.takeSend!(send('!echo hi', false))).toBeNull();
    expect(await module.takeSend!(send('echo hi', true))).toBeNull();
    expect(await module.takeSend!(send('!', true))).toBeNull();
    expect(await module.takeSend!(send('!echo hi', true))).toEqual({ id: expect.any(String) });
  });

  it('lists a session\'s runs and tells them live as they go', async () => {
    const { module, route, app, send } = setUp();
    const stream = await openStream(route, { session: 's1' });
    expect(stream.refusal).toBeUndefined();
    const taken = await module.takeSend!(send('!echo hi', true));
    await expect.poll(() => stream.events.at(-1)?.run.state).toBe('done');
    expect(stream.events[0]).toMatchObject({ type: 'shell_run', sessionId: 's1', run: { id: taken!.id, state: 'running', command: 'echo hi' } });
    expect(stream.events.at(-1)!.run).toMatchObject({ stdout: 'hi\n', exitCode: 0 });
    stream.close();
    await expect.poll(async () => (await request(app).get('/shell-commands/s1')).body.runs?.[0]?.state).toBe('done');
    expect((await request(app).get('/shell-commands/nope')).status).toBe(404);
  });

  it('refuses a stream without a session it knows', async () => {
    const { route } = setUp();
    expect((await openStream(route, {})).refusal).toMatchObject({ status: 400 });
    expect((await openStream(route, { session: 'nope' })).refusal).toMatchObject({ status: 404 });
  });
});
