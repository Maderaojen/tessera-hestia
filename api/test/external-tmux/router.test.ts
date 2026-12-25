import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAdoptions } from '../../src/external-tmux/adopt.js';
import { createExternalTmuxRouter, type RouterDeps } from '../../src/external-tmux/router.js';
import type { ScanDeps } from '../../src/external-tmux/scan.js';
import { claudeCodeRuntime } from '../../src/runtimes/claude-code.js';

const SEP = '|:hx:|';

function setup(options: { localTool?: boolean; command?: string; session?: string; adopted?: boolean } = {}) {
  const run = vi.fn<ScanDeps['run']>(async (_socket, args) => {
    if (args[0] === 'list-panes') return [options.session ?? 'work', 0, 0, 'zsh', 0, '%2', 200, options.command ?? 'zsh', '/w/p', 1, 1].join(SEP);
    if (args[0] === 'display-message') return `${options.session ?? 'work'}\n`;
    return '';
  });
  const scan: ScanDeps = {
    run,
    servers: async () => [{ name: 'default', socketPath: '/s/default' }],
    processes: async () => [{ pid: 200, ppid: 1, comm: 'zsh', args: 'zsh' }],
    paneCommand: async (reported) => reported,
    drivers: () => [claudeCodeRuntime],
    profiles: async () => [],
    sessions: async () => (options.adopted ? [{ id: 'moved', adoptedFrom: { server: 'default', tmuxSession: 'work', paneId: '%2', panePid: 200, at: 'x' } }] as never : []),
    projects: async () => [{ id: 'p1', name: 'proj', root: '/w', links: [] }],
    permissionMode: async () => null,
    ownTmuxNames: async () => new Set(),
  };
  const resolveServer = async (name: string) => (name === 'default' ? { name, socketPath: '/s/default' } : null);
  const openHere = vi.fn<RouterDeps['openHere']>(async () => ({ sessionId: 'new' }));
  const record = vi.fn(async () => {});
  const adoptions = createAdoptions({ scan, resolveServer, alive: () => false, sleep: async () => {}, now: Date.now, continueInHestia: async () => ({ ok: true, sessionId: 'x' }) });
  const app = express();
  app.use(express.json());
  app.use('/external-tmux', createExternalTmuxRouter({
    scan, adoptions, resolveServer, socketDir: async () => '/private/tmp/tmux-501', isLocalTool: () => !!options.localTool, openHere, record, log: () => {},
  }));
  return { app, run, openHere, record };
}

const ref = { server: 'default', paneId: '%2', panePid: 200 };

describe('/external-tmux', () => {
  it('lists the outside panes', async () => {
    const { app } = setup();
    const res = await request(app).get('/external-tmux').expect(200);
    expect(res.body).toMatchObject({ socketDir: '/private/tmp/tmux-501', panes: [{ server: 'default', tmuxSession: 'work', kind: 'shell', projectSuggestion: { kind: 'existing', projectId: 'p1' } }] });
  });

  it('is not for the hestia command\'s local token (what CLIs in Hestia panes can reach)', async () => {
    const { app, run } = setup({ localTool: true });
    expect((await request(app).get('/external-tmux').expect(403)).body.code).toBe('login_required');
    expect((await request(app).post('/external-tmux/close').send(ref).expect(403)).body.code).toBe('login_required');
    expect(run).not.toHaveBeenCalled();
  });

  it('closes only a pane moved into Hestia, once it is back at a shell, and never a Hestia session', async () => {
    const adopted = setup({ adopted: true });
    await request(adopted.app).post('/external-tmux/close').send(ref).expect(200);
    expect(adopted.run).toHaveBeenCalledWith('/s/default', ['kill-pane', '-t', '%2']);
    expect(adopted.record).toHaveBeenCalledWith(expect.anything(), 'moved', 'external_pane_close', 'ok', expect.anything());

    // The user's own shell pane, never moved in: not Hestia's to close.
    const own = setup();
    expect((await request(own.app).post('/external-tmux/close').send(ref).expect(403)).body.code).toBe('external_pane_not_adopted');
    expect(own.run).not.toHaveBeenCalledWith('/s/default', ['kill-pane', '-t', '%2']);

    const busy = setup({ command: 'vim', adopted: true });
    expect((await request(busy.app).post('/external-tmux/close').send(ref).expect(409)).body.code).toBe('external_pane_busy');
    expect(busy.run).not.toHaveBeenCalledWith('/s/default', ['kill-pane', '-t', '%2']);

    const hestia = setup({ session: 'hestia-dev-83e2834b-39e6-4220-ab4c-24f949521947', adopted: true });
    expect((await request(hestia.app).post('/external-tmux/close').send(ref).expect(409)).body.code).toBe('external_pane_hestia');

    expect((await request(adopted.app).post('/external-tmux/close').send({ ...ref, panePid: 201 }).expect(409)).body.code).toBe('adopt_pane_changed');
    expect((await request(adopted.app).post('/external-tmux/close').send({ ...ref, server: '../x' }).expect(409)).body.code).toBe('adopt_pane_changed');
    expect((await request(adopted.app).post('/external-tmux/close').send({ ...ref, paneId: '0; kill-server' }).expect(400)).body.code).toBe('invalid_request');
  });

  it('opens a new session in a shell pane\'s folder, leaving the pane alone', async () => {
    const { app, openHere, run, record } = setup();
    expect((await request(app).post('/external-tmux/open-here').send({ ...ref, projectId: 'p1' }).expect(201)).body).toEqual({ sessionId: 'new' });
    expect(openHere.mock.calls[0]![0]).toMatchObject({ project: { projectId: 'p1' }, pane: { pane: { cwd: '/w/p' } } });
    expect(run.mock.calls.some(([, args]) => args[0] === 'send-keys' || args[0] === 'kill-pane')).toBe(false);
    expect(record).toHaveBeenCalledWith(expect.anything(), 'new', 'create', 'ok', expect.objectContaining({ from: 'external_tmux' }));
  });

  it('refuses to move in a pane whose CLI Hestia can\'t continue, and an unknown move', async () => {
    const { app } = setup();
    const res = await request(app).post('/external-tmux/adopt').send({ ...ref, providerSessionId: '60b0002e-474c-4264-9609-b462b98b465b', exit: 'hestia', projectName: 'x' }).expect(409);
    expect(res.body.code).toBe('adopt_not_supported');
    expect((await request(app).get('/external-tmux/adoptions/nope').expect(404)).body.code).toBe('adoption_not_found');
  });
});
