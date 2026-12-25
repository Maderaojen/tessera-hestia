import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_PREVIEWS_CAPABILITY, PREVIEW_LINK_TTL_MS, type AppPreviewsReport, type PreviewRecord } from '../../../src/contract/appPreviews.js';
import { createAppPreviewsModule } from '../../../src/extensions/app-previews/index.js';
import { previewLinks } from '../../../src/extensions/app-previews/links.js';
import type { ModuleHost } from '../../../src/module-host/types.js';
import { stubModuleHost } from '../../support/module-host.js';
import { resolveWorkflow, type ResolvedWorkflow } from '../../../src/contract/workflow.js';
import { hasHestiaWorkflow, workflowsOf } from '../../support/workflows.js';

// /api/app-previews through the module as main.ts mounts it: the open
// route in front of a stand-in login gate, the list behind it, on a stub
// host whose previews dir is a temporary folder.

const NOW = Date.parse('2026-11-18T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
let root: string;
let clock: number;

// `x-login: yes` is the user's own login; `x-login: tool` an agent's local tool token; none, no login.
const requireLogin: ModuleHost['auth']['requireLogin'] = (req, res, next) => {
  if (req.headers['x-login'] === 'yes') { next(); return; }
  res.status(403).json({ error: 'login_required' });
};

function app(tickets?: Partial<ModuleHost['tickets']>, send?: ModuleHost['sessions']['send'], workflows: ModuleHost['workflows'] | null = workflowsOf()) {
  const host = stubModuleHost({ stateDir: root, auth: { requireLogin }, ...(workflows ? { workflows } : {}), ...(tickets ? { tickets } : {}), ...(send ? { sessions: { send } } : {}) });
  const now = () => clock;
  const { module, publicRoutes } = createAppPreviewsModule(host, { now, links: previewLinks(now) });
  const server = express();
  server.use(express.json());
  for (const route of publicRoutes) server.use(`/api${route.path}`, route.router);
  server.use('/api', (req, res, next) => (req.headers['x-login'] ? next() : res.status(401).json({ error: 'not_authenticated' })));
  for (const route of module.routes) server.use(`/api${route.path}`, route.router);
  return { module, server };
}

const MOBILE = Buffer.from('mobile bytes');
const MACOS = Buffer.from('mac zip bytes!');

async function writePreview(id: string, builtAt: number, changes: Partial<PreviewRecord> = {}, files = { mobile: MOBILE, macos: MACOS }) {
  const dir = path.join(root, 'previews', id);
  await mkdir(dir, { recursive: true });
  // Its worktree is there unless a test takes it away.
  await mkdir(path.join(root, 'work', id), { recursive: true });
  await writeFile(path.join(dir, 'mobile.zip'), files.mobile);
  await writeFile(path.join(dir, 'macos.zip'), files.macos);
  const record: PreviewRecord = {
    format: 1, id, label: `工單 ${id}`, branch: `ticket/${id}`, worktree: path.join(root, 'work', id), commit: 'abcdef0123456789', dirty: true,
    version: '0.1.0-600-abcdef0', builtAt: new Date(builtAt).toISOString(), expiresAt: new Date(builtAt + 7 * DAY).toISOString(),
    mobile: { file: 'mobile.zip', checksum: 'ab12', sessionKey: 'iv:key', size: MOBILE.length, fingerprints: { ios: 'aaaaaaaaaaaa', android: 'bbbbbbbbbbbb' } },
    macos: { file: 'macos.zip', sha256: 'c'.repeat(64), size: MACOS.length, fingerprint: 'dddddddddddd', signature: 'c2ln' },
    ...changes,
  };
  await writeFile(path.join(dir, 'preview.json'), JSON.stringify(record));
  return record;
}

const list = async (server: express.Express) => (await request(server).get('/api/app-previews').set('x-login', 'yes').expect(200)).body as AppPreviewsReport;

beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'hestia-app-previews-')); clock = NOW; });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe.skipIf(!hasHestiaWorkflow)('/app-previews', () => {
  it('lists its capability, and nothing while there are no previews', async () => {
    const { module, server } = app();
    expect(module.capabilities).toEqual([APP_PREVIEWS_CAPABILITY]);
    const res = await request(server).get('/api/app-previews').set('x-login', 'yes').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ version: 1, previews: [] });
  });

  it('answers only the user\'s own login', async () => {
    const { server } = app();
    await request(server).get('/api/app-previews').expect(401);
    expect((await request(server).get('/api/app-previews').set('x-login', 'tool').expect(403)).body.error).toBe('login_required');
  });

  it('lists the live previews newest first, each part with its link; drops malformed ones and deletes expired ones', async () => {
    const { server } = app();
    await writePreview('older', NOW - 2 * DAY);
    const newer = await writePreview('newer', NOW - DAY);
    await writePreview('expired', NOW - 8 * DAY);
    await writePreview('too-long', NOW - DAY, { expiresAt: new Date(NOW + 30 * DAY).toISOString() });
    await writePreview('other-id', NOW - DAY, { id: 'not-its-folder' });
    await writePreview('newer-format', NOW - DAY, { format: 2 as 1 });
    await mkdir(path.join(root, 'previews', '.staging-x-1'), { recursive: true });
    await writeFile(path.join(root, 'previews', 'junk'), 'not a folder');

    const report = await list(server);
    expect(report.previews.map((preview) => preview.id)).toEqual(['newer', 'older']);
    const [first] = report.previews;
    expect(first).toMatchObject({ id: 'newer', label: newer.label, branch: newer.branch, commit: newer.commit, dirty: true, version: newer.version, builtAt: newer.builtAt, expiresAt: newer.expiresAt });
    expect(first).not.toHaveProperty('worktree');
    expect(first.mobile).toMatchObject({ ...newer.mobile, path: expect.stringMatching(/^\/api\/app-previews\/newer\/mobile\.zip\?link=\d+\.[A-Za-z0-9_-]{43}$/) });
    expect(first.macos).toMatchObject({ ...newer.macos, path: expect.stringMatching(/^\/api\/app-previews\/newer\/macos\.zip\?link=/) });
    expect(existsSync(path.join(root, 'previews', 'expired'))).toBe(false);
    expect(existsSync(path.join(root, 'previews', 'too-long'))).toBe(false);
    expect(existsSync(path.join(root, 'previews', 'newer-format'))).toBe(true);
  });

  it('lists its ticket and what the round changed, and deletes one whose worktree is gone (merged or given up)', async () => {
    const { server } = app();
    await writePreview('ticketed', NOW, { ticket: '019a-c8f7d2c7d815', changes: ['feat: the strip says what changed', 'fix: one tap'], changedAt: '2026-11-18T09:00:00.000Z' });
    await writePreview('merged', NOW - DAY);
    await rm(path.join(root, 'work', 'merged'), { recursive: true });
    const report = await list(server);
    expect(report.previews.map((preview) => preview.id)).toEqual(['ticketed']);
    expect(report.previews[0]).toMatchObject({ ticket: '019a-c8f7d2c7d815', changes: ['feat: the strip says what changed', 'fix: one tap'], changedAt: '2026-11-18T09:00:00.000Z' });
    expect(existsSync(path.join(root, 'previews', 'merged'))).toBe(false);
  });

  it('keeps one whose worktree is gone while the parked worktrees can\'t be read, and logs it (ADR 0123 E)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { server } = app({ project: async () => null, parkedWorktrees: async () => { throw new Error('ledger busy'); } });
    await writePreview('maybe', NOW);
    await rm(path.join(root, 'work', 'maybe'), { recursive: true });
    const report = await list(server);
    expect(report.previews.map((preview) => preview.id)).toEqual(['maybe']);
    expect(existsSync(path.join(root, 'previews', 'maybe'))).toBe(true);
    expect(errors.mock.calls.some((call) => String(call[0]).includes('app_previews_parked_unreadable'))).toBe(true);
    errors.mockRestore();
  });

  it('keeps one whose worktree was only parked to free a place (ADR 0107), and lists it', async () => {
    const parked = path.join(root, 'work', 'parked');
    const { server } = app({ project: async () => null, parkedWorktrees: async () => new Set([parked]) });
    await writePreview('parked', NOW);
    await writePreview('merged', NOW - DAY);
    await rm(parked, { recursive: true });
    await rm(path.join(root, 'work', 'merged'), { recursive: true });
    const report = await list(server);
    expect(report.previews.map((preview) => preview.id)).toEqual(['parked']);
    expect(existsSync(path.join(root, 'previews', 'parked'))).toBe(true);
    expect(existsSync(path.join(root, 'previews', 'merged'))).toBe(false);
  });

  it('keeps one whose worktree is gone while the parked worktrees can\'t be read, and logs it (ADR 0123 E)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { server } = app({ project: async () => null, parkedWorktrees: async () => { throw new Error('ledger busy'); } });
    await writePreview('maybe', NOW);
    await rm(path.join(root, 'work', 'maybe'), { recursive: true });
    const report = await list(server);
    expect(report.previews.map((preview) => preview.id)).toEqual(['maybe']);
    expect(existsSync(path.join(root, 'previews', 'maybe'))).toBe(true);
    expect(errors.mock.calls.some((call) => String(call[0]).includes('app_previews_parked_unreadable'))).toBe(true);
    errors.mockRestore();
  });

  it('lists every ticket of a group\'s preview (ADR 0096), and reads a record that names one as before', async () => {
    const { server } = app();
    await writePreview('group', NOW, { ticket: 't-1', tickets: ['t-1', 't-2'] });
    await writePreview('older', NOW - 1000, { ticket: 't-3' });
    await writePreview('bad-group', NOW - 2000, { ticket: 't-4', tickets: ['../x'] });
    const report = await list(server);
    expect(report.previews.map((preview) => preview.id)).toEqual(['group', 'older']);
    expect(report.previews[0]).toMatchObject({ ticket: 't-1', tickets: ['t-1', 't-2'] });
    expect(report.previews[1]).toMatchObject({ ticket: 't-3' });
    expect(report.previews[1]).not.toHaveProperty('tickets');
  });

  it('lists each ticket\'s preview with its ticket\'s project, asked once a ticket; none when no one knows it', async () => {
    const asked: string[] = [];
    const { server } = app({
      async project(ticket) {
        asked.push(ticket);
        if (ticket === 'broken') throw new Error('ledger unreadable');
        return ticket.startsWith('t-') ? `project-of-${ticket}` : null;
      },
    });
    await writePreview('one', NOW, { ticket: 't-1' });
    await writePreview('one-again', NOW - 1000, { ticket: 't-1' });
    await writePreview('unknown', NOW - 2000, { ticket: 'x-9' });
    await writePreview('broken', NOW - 3000, { ticket: 'broken' });
    await writePreview('no-ticket', NOW - 4000);
    const report = await list(server);
    expect(report.previews.map((preview) => [preview.id, preview.project ?? null])).toEqual([
      ['one', 'project-of-t-1'], ['one-again', 'project-of-t-1'], ['unknown', null], ['broken', null], ['no-ticket', null],
    ]);
    expect(asked.sort()).toEqual(['broken', 't-1', 'x-9']);
  });

  it('lists no project on a host without the tickets\' port (an older one, or no ledger)', async () => {
    const { server } = app();
    await writePreview('one', NOW, { ticket: 't-1' });
    expect((await list(server)).previews[0]).not.toHaveProperty('project');
  });

  // docs/plans/project-workflow.md (the user, 2026-11-22: 「照建議」): what its button leads to, by its repo's workflow.
  it('says what a look leads to by its repo\'s workflow: tests, landing, or only the look; nothing on a host without workflows', async () => {
    const preview = { kind: 'app-bundle' as const, build: 'npm run preview' };
    const ofRepo: Record<string, ResolvedWorkflow> = {
      tests: resolveWorkflow({ json: { version: 1, preview, confirm: { run: 'npm test' }, land: { run: 'land' } } }, { landScript: false, landCommand: true }),
      land: resolveWorkflow({ json: { version: 1, preview, land: { run: 'land' } } }, { landScript: false, landCommand: false }),
      look: resolveWorkflow({ json: { version: 1, preview } }, { landScript: false, landCommand: false }),
    };
    const asked: string[] = [];
    const workflows = { of: async (folder: string) => { asked.push(folder); return ofRepo[path.basename(folder)] ?? Promise.reject(new Error('unreadable')); } };
    const { server } = app(undefined, undefined, workflows);
    for (const [id, at] of [['tests', 1], ['land', 2], ['look', 3], ['broken', 4]] as const) await writePreview(id, NOW + at);
    const listed = Object.fromEntries((await list(server)).previews.map((each) => [each.id, each.afterSeen]));
    expect(listed).toEqual({ tests: 'tests', land: 'land', look: 'look', broken: undefined });
    expect(asked).toHaveLength(4);
    const { server: older } = app(undefined, undefined, null);
    expect((await list(older)).previews.every((each) => !('afterSeen' in each))).toBe(true);
  });

  it('leaves out a part whose zip is missing, a link or not its size, and a preview with no part left', async () => {
    const { server } = app();
    await writePreview('half', NOW, {}, { mobile: MOBILE, macos: Buffer.from('other size') });
    await writePreview('none', NOW);
    await rm(path.join(root, 'previews', 'none', 'mobile.zip'));
    await rm(path.join(root, 'previews', 'none', 'macos.zip'));
    await writePreview('linked', NOW);
    await rm(path.join(root, 'previews', 'linked', 'mobile.zip'));
    await symlink(path.join(root, 'previews', 'half', 'mobile.zip'), path.join(root, 'previews', 'linked', 'mobile.zip'));
    const report = await list(server);
    expect(report.previews.map((preview) => [preview.id, Boolean(preview.mobile), Boolean(preview.macos)])).toEqual([['half', true, false], ['linked', false, true]]);
  });

  it('hands a zip over its link, without a login, until the link is past its time', async () => {
    const { server } = app();
    await writePreview('one', NOW);
    const [preview] = (await list(server)).previews;
    const mobile = await request(server).get(preview.mobile!.path).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(mobile.headers['content-type']).toBe('application/zip');
    expect(Number(mobile.headers['content-length'])).toBe(MOBILE.length);
    expect(mobile.body).toEqual(MOBILE);
    await request(server).get(preview.macos!.path).expect(200);

    clock = NOW + PREVIEW_LINK_TTL_MS + 1;
    expect((await request(server).get(preview.mobile!.path).expect(403)).body.error).toBe('preview_link_invalid');
  });

  it('refuses a link for another file or preview, a made-up one, and none', async () => {
    const { server } = app();
    await writePreview('one', NOW);
    await writePreview('two', NOW);
    const report = await list(server);
    const one = report.previews.find((preview) => preview.id === 'one')!;
    const link = one.mobile!.path.split('?link=')[1];
    for (const url of [
      `/api/app-previews/one/macos.zip?link=${link}`,
      `/api/app-previews/two/mobile.zip?link=${link}`,
      `/api/app-previews/one/mobile.zip?link=${Number(link.split('.')[0])}.${'A'.repeat(43)}`,
      '/api/app-previews/one/mobile.zip',
    ]) {
      expect((await request(server).get(url).expect(403)).body.error, url).toBe('preview_link_invalid');
    }
  });

  it('serves only a preview\'s two zips, by an id of its form', async () => {
    const { server } = app();
    await writePreview('one', NOW);
    for (const url of ['/api/app-previews/one/preview.json', '/api/app-previews/..%2F..%2Fetc/mobile.zip', '/api/app-previews/ONE/mobile.zip']) {
      expect((await request(server).get(`${url}?link=x`).expect(404)).body.error, url).toBe('not_found');
    }
  });

  it('answers 404 for a preview gone or expired after its link was made', async () => {
    const { server } = app();
    await writePreview('one', NOW);
    // Expires a minute from now, well within its link's time.
    await writePreview('two', NOW - 7 * DAY + 60_000);
    const report = await list(server);
    await rm(path.join(root, 'previews', 'one'), { recursive: true });
    expect((await request(server).get(report.previews.find((p) => p.id === 'one')!.mobile!.path).expect(404)).body.error).toBe('not_found');
    clock = NOW + 2 * 60_000;
    expect((await request(server).get(report.previews.find((p) => p.id === 'two')!.mobile!.path).expect(404)).body.error).toBe('not_found');
  });

  it('marks a build seen for the user\'s own login only, and lists it until a newer build replaces it', async () => {
    const { server } = app();
    const record = await writePreview('one', NOW);
    const seen = (agent: request.Test) => agent.send({ builtAt: record.builtAt });
    await seen(request(server).post('/api/app-previews/one/seen')).expect(401);
    expect((await seen(request(server).post('/api/app-previews/one/seen').set('x-login', 'tool')).expect(403)).body.error).toBe('login_required');
    expect((await list(server)).previews[0].seen).toBeUndefined();

    clock = NOW + 60_000;
    const res = await seen(request(server).post('/api/app-previews/one/seen').set('x-login', 'yes')).expect(200);
    expect(res.body).toEqual({ seen: { at: new Date(NOW + 60_000).toISOString() } });
    expect((await list(server)).previews[0].seen).toEqual({ at: new Date(NOW + 60_000).toISOString() });
    // The file the tap runner reads, beside preview.json.
    expect(JSON.parse(await readFile(path.join(root, 'previews', 'one', 'seen.json'), 'utf-8'))).toEqual({ format: 1, builtAt: record.builtAt, at: new Date(NOW + 60_000).toISOString() });

    // A newer build of the same preview isn't seen, and the old build's time is refused.
    const newer = await writePreview('one', NOW + 120_000);
    expect((await list(server)).previews[0].seen).toBeUndefined();
    expect((await seen(request(server).post('/api/app-previews/one/seen').set('x-login', 'yes')).expect(409)).body.error).toBe('preview_replaced');
    await request(server).post('/api/app-previews/one/seen').set('x-login', 'yes').send({ builtAt: newer.builtAt }).expect(200);
  });

  // 「點擊開始測試是真的會開始嗎」 (2026-11-22): the ticket's conversation is told, as the user's message, before the press answers.
  it('a seen build is sent to its ticket\'s conversation to run its taps and land; nobody to tell, the press still works', async () => {
    const sent: { id: string; text: string }[] = [];
    const send: ModuleHost['sessions']['send'] = async (id, text) => { sent.push({ id, text }); return { status: 'sent', queued: false }; };
    const { server } = app({ project: async () => 'p1', session: async (ticket) => (ticket === 'T1' ? 's-1' : null) }, send);
    const record = await writePreview('one', NOW, { ticket: 'T1' });
    await request(server).post('/api/app-previews/one/seen').set('x-login', 'yes').send({ builtAt: record.builtAt }).expect(200);
    expect(sent).toHaveLength(1);
    // Pressed again, the same build (ADR 0123): seen already, the conversation not told twice.
    const again = await request(server).post('/api/app-previews/one/seen').set('x-login', 'yes').send({ builtAt: record.builtAt }).expect(200);
    expect(again.body).toMatchObject({ already: true, seen: { at: expect.any(String) } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.id).toBe('s-1');
    expect(sent[0]!.text).toContain('工單 one');
    expect(sent[0]!.text).toContain('run.sh --only');
    expect(sent[0]!.text).toContain('scripts/land.sh');

    const other = await writePreview('two', NOW, { ticket: 'T2' });
    await request(server).post('/api/app-previews/two/seen').set('x-login', 'yes').send({ builtAt: other.builtAt }).expect(200);
    expect(sent).toHaveLength(1);
  });

  it('tells the conversation on a second 沒問題 when the first press found nobody to tell (ADR 0123: made already, not lost)', async () => {
    const sent: { id: string; text: string }[] = [];
    const send: ModuleHost['sessions']['send'] = async (id, text) => { sent.push({ id, text }); return { status: 'sent', queued: false }; };
    let session: string | null = null;
    const { server } = app({ project: async () => 'p1', session: async () => session }, send);
    const record = await writePreview('one', NOW, { ticket: 'T1' });
    await request(server).post('/api/app-previews/one/seen').set('x-login', 'yes').send({ builtAt: record.builtAt }).expect(200);
    expect(sent).toHaveLength(0);
    session = 's-1';
    expect((await request(server).post('/api/app-previews/one/seen').set('x-login', 'yes').send({ builtAt: record.builtAt }).expect(200)).body.already).toBe(true);
    expect(sent.map((one) => one.id)).toEqual(['s-1']);
    await request(server).post('/api/app-previews/one/seen').set('x-login', 'yes').send({ builtAt: record.builtAt }).expect(200);
    expect(sent).toHaveLength(1);
  });

  it('refuses seen for no such preview and a body without the build', async () => {
    const { server } = app();
    await writePreview('one', NOW);
    expect((await request(server).post('/api/app-previews/two/seen').set('x-login', 'yes').send({ builtAt: new Date(NOW).toISOString() }).expect(404)).body.error).toBe('not_found');
    expect((await request(server).post('/api/app-previews/one/seen').set('x-login', 'yes').send({}).expect(400)).body.error).toBe('invalid_request');
    expect((await request(server).post('/api/app-previews/ONE/seen').set('x-login', 'yes').send({ builtAt: 'x' }).expect(400)).body.error).toBe('invalid_request');
  });
});

// 一個通過 (ADR 0099, 2026-12-05): the decision is the ticket's own 通過, read
// through ModuleHost.tickets.about; a pass with nothing sent yet tells the
// preview's conversation to send it (as 沒問題 did); seen.json written before
// still counts.
describe.skipIf(!hasHestiaWorkflow)('/app-previews and the ticket\'s 通過', () => {
  const sentTo = () => {
    const sent: { id: string; text: string }[] = [];
    const send: ModuleHost['sessions']['send'] = async (id, text) => { sent.push({ id, text }); return { status: 'sent', queued: false }; };
    return { sent, send };
  };

  it('lists a preview whose ticket is passed as decided, at the pass; one with no pass stays undecided', async () => {
    const passedAt = '2026-11-18T09:30:00.000Z';
    const { module, server } = app({ project: async () => 'p1', about: async (ids) => ids.map((id) => ({ id, title: id, project: 'p1', session: null, ...(id === 'T1' ? { passedAt } : {}) })) });
    await writePreview('one', NOW, { ticket: 'T1' });
    await writePreview('two', NOW - 1000, { ticket: 'T2' });
    const report = await list(server);
    expect(report.previews.find((preview) => preview.id === 'one')?.seen).toEqual({ at: passedAt });
    expect(report.previews.find((preview) => preview.id === 'two')?.seen).toBeUndefined();
    expect(await module.ticketsSeen!()).toEqual([{ id: 'one', label: '工單 one', seenAt: passedAt, tickets: ['T1'] }]);
  });

  it('names each preview by its tickets\' numbers (ADR 0100): its own, else the ledger\'s for one built before, with its build', async () => {
    const { server } = app({ project: async () => 'p1', about: async (ids) => ids.map((id) => ({ id, title: id, project: 'p1', session: null, ref: id === 'T1' ? 'Q-T1' : null })) });
    await writePreview('one', NOW, { ticket: 'T1' });
    await writePreview('two', NOW - 1000, { ticket: 'T2', tickets: ['T2', 'T3'], refs: ['Q-T2', 'Q-T3'], build: 3 });
    await writePreview('three', NOW - 2000, { ticket: 'T9' });
    const report = await list(server);
    const named = Object.fromEntries(report.previews.map((preview) => [preview.id, [preview.refs ?? null, preview.build ?? null]]));
    expect(named).toEqual({ one: [['Q-T1'], null], two: [['Q-T2', 'Q-T3'], 3], three: [null, null] });
  });

  it('still counts a build said 沒問題 before (seen.json), with no ledger to ask', async () => {
    const { server } = app();
    const record = await writePreview('one', NOW, { ticket: 'T1' });
    await writeFile(path.join(root, 'previews', 'one', 'seen.json'), JSON.stringify({ format: 1, builtAt: record.builtAt, at: new Date(NOW).toISOString() }));
    expect((await list(server)).previews[0]?.seen).toEqual({ at: new Date(NOW).toISOString() });
  });

  it('a pass tells the conversation of the ticket\'s preview to send it, once a preview; one said 沒問題 before is not told again', async () => {
    const { sent, send } = sentTo();
    const { module } = app({ project: async () => 'p1', session: async (ticket) => `s-${ticket}` }, send);
    await writePreview('group', NOW, { ticket: 'T1', tickets: ['T1', 'T2'] });
    const old = await writePreview('older', NOW - 1000, { ticket: 'T3' });
    await writeFile(path.join(root, 'previews', 'older', 'seen.json'), JSON.stringify({ format: 1, builtAt: old.builtAt, at: new Date(NOW).toISOString() }));
    await writePreview('other', NOW - 2000, { ticket: 'T4' });
    const told = await module.ticketsPassed!(['T1', 'T2', 'T3']);
    // Those it told a conversation to send: the ledger sends the rest itself (ADR 0099 §7).
    expect([...(told ?? [])].sort()).toEqual(['T1', 'T2']);
    // The group's preview: each of its conversations once; the older one was told when it was said 沒問題; T4 wasn't passed.
    expect(sent.map((each) => each.id).sort()).toEqual(['s-T1', 's-T2']);
    expect(sent[0]!.text).toContain('工單 group');
    expect(sent[0]!.text).toContain('「通過」');
    expect(sent[0]!.text).toContain('scripts/land.sh');
  });

  // 工單 Q-T1338 (2026-12-15): a build said 沒問題 holds back only that build — the same preview rebuilt after a fix is sent again.
  it('a build said 沒問題 is not told again; the same preview rebuilt is told on its pass', async () => {
    const { sent, send } = sentTo();
    const { module } = app({ project: async () => 'p1', session: async (ticket) => `s-${ticket}` }, send);
    const first = await writePreview('pins', NOW - 1000, { ticket: 'T1', tickets: ['T1', 'T2'] });
    await writeFile(path.join(root, 'previews', 'pins', 'seen.json'), JSON.stringify({ format: 1, builtAt: first.builtAt, at: new Date(NOW).toISOString() }));
    expect(await module.ticketsPassed!(['T1'])).toEqual([]);
    expect(sent).toEqual([]);
    // Fixed and rebuilt: preview.json written whole again, its seen.json naming the build before.
    await writePreview('pins', NOW, { ticket: 'T1', tickets: ['T1', 'T2'] });
    expect([...(await module.ticketsPassed!(['T2'])) ?? []].sort()).toEqual(['T2']);
    expect(sent.map((each) => each.id).sort()).toEqual(['s-T1', 's-T2']);
  });
});

describe.skipIf(!hasHestiaWorkflow)('a folder moved or renamed in Hestia', () => {
  it('puts each preview\'s worktree where it is now, the rest of its file kept, before the list would drop it as gone', async () => {
    const written = await writePreview('moving', NOW - DAY);
    await writePreview('staying', NOW - DAY);
    const { previewStore } = await import('../../../src/extensions/app-previews/store.js');
    const store = previewStore(path.join(root, 'previews'), () => clock);
    const from = path.join(root, 'work', 'moving');
    const to = path.join(root, 'work', 'moved');
    const map = (p: string) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : null);

    expect(await store.relocate(map, false)).toBe(1);
    expect(JSON.parse(await readFile(path.join(root, 'previews', 'moving', 'preview.json'), 'utf8')).worktree).toBe(from);
    const { rename } = await import('node:fs/promises');
    await rename(from, to);
    expect(await store.relocate(map, true)).toBe(1);
    expect(JSON.parse(await readFile(path.join(root, 'previews', 'moving', 'preview.json'), 'utf8'))).toEqual({ ...written, worktree: to });
    expect((await store.list()).map((preview) => preview.id).sort()).toEqual(['moving', 'staying']);
  });
});
