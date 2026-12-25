import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { NOTICE_CATALOG_MAX, NOTICE_EVENTS_MAX } from '../../../src/contract/noticeLog.js';
import { createNoticeLogModule } from '../../../src/extensions/notice-log/index.js';
import { readNoticeCatalog, readNoticeEvent } from '../../../src/extensions/notice-log/events.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import type { ModuleScheduledPass, ModuleSignal } from '../../../src/module-host/types.js';
import { apiMeta } from '../../../src/routes/meta.js';
import { stubModuleHost } from '../../support/module-host.js';

// The notice log as the core sees it: its capability, the app's events
// (POST /notice-events, a login's only), the signals it keeps, its pass on
// the schedule, and a day's findings by route and by `hestia notice-log`.

const NOW = new Date(2026, 11, 14, 12);

function setUp() {
  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'hestia-notice-module-'));
  const listeners: ((signal: ModuleSignal) => void)[] = [];
  const passes: ModuleScheduledPass[] = [];
  const host = stubModuleHost({
    stateDir,
    sessions: { recorded: async (id: string) => id === 's1' },
    auth: { requireLogin: (req, res, next) => (req.headers['x-login'] ? next() : res.status(403).json({ error: 'login_required' })) },
    signals: { on: (listener) => { listeners.push(listener); return () => {}; } },
    schedule: { every: (pass) => { passes.push(pass); return { wake: () => {}, stop: () => {} }; } },
  });
  const module = createNoticeLogModule(host, { now: () => NOW });
  const app = express().use(express.json());
  for (const route of module.routes) app.use(route.path, route.router);
  return { module, app, listeners, passes };
}

const event = (overrides: Record<string, unknown> = {}) => ({ at: NOW.toISOString(), noticeId: 'chat.delivery.unconfirmed', kind: 'shown', sessionId: 's1', ...overrides });

describe('the notice-log module', () => {
  it('declares notice_events only while loaded', () => {
    expect(apiMeta([createNoticeLogModule(createModuleHost())]).capabilities).toContain('notice_events');
    expect(apiMeta().capabilities).not.toContain('notice_events');
  });

  it('takes the app\'s events from a login only, keeping the valid ones of known sessions', async () => {
    const { app } = setUp();
    expect((await request(app).post('/notice-events').send({ events: [event()] })).status).toBe(403);
    const answer = await request(app).post('/notice-events').set('x-login', '1').send({
      events: [event(), event({ sessionId: 'other' }), event({ kind: 'blinked' }), event({ group: 'respond', params: { tool: 'Bash' } })],
    });
    expect(answer.body).toEqual({ accepted: 2 });
    expect((await request(app).post('/notice-events').set('x-login', '1').send({ nope: true })).status).toBe(400);
    const many = Array.from({ length: NOTICE_EVENTS_MAX + 5 }, () => event());
    expect((await request(app).post('/notice-events').set('x-login', '1').send({ events: many })).body).toEqual({ accepted: NOTICE_EVENTS_MAX });
  });

  it('keeps the app\'s catalog sent with a batch, and judges unknown ids against it', async () => {
    const { module, app, passes } = setUp();
    module.start!();
    const catalog = [{ id: 'chat.delivery.unconfirmed', group: 'delivery' }];
    const sent = await request(app).post('/notice-events').set('x-login', '1').send({ events: [event(), event({ noticeId: 'chat.gone' })], catalog });
    expect(sent.body).toEqual({ accepted: 2 });
    await passes[0]!.run();
    const read = await request(app).get('/notice-log/findings').query({ day: '2026-12-14' });
    expect(read.body.findings).toEqual([expect.objectContaining({ rule: 'notice.unknown-id', key: 'chat.gone' })]);
  });

  it('snapshots the session\'s recent journal into the findings as soon as a 「這則不對」 comes', async () => {
    const { module, app, listeners } = setUp();
    module.start!();
    listeners[0]!({ sessionId: 's1', conversationId: 'c1', type: 'send', stage: 'flagged', at: new Date(NOW.getTime() - 60_000).toISOString(), sentAt: new Date(NOW.getTime() - 90_000).toISOString(), text: 'hi', bang: false, slash: false });
    await request(app).post('/notice-events').set('x-login', '1').send({ events: [event({ kind: 'disputed', group: 'delivery' })] });
    const read = await request(app).get('/notice-log/findings').query({ day: '2026-12-14' });
    expect(read.body.findings).toEqual([expect.objectContaining({ rule: 'notice.disputed', sessionId: 's1', facts: expect.objectContaining({ lines: 1 }) })]);
    expect(read.body.findings[0].evidence).toHaveLength(2);
  });

  it('leaves out a catalog that isn\'t wholly one, keeping the events', () => {
    expect(readNoticeCatalog({ events: [], catalog: [{ id: 'chat.a', group: 'respond' }] })).toEqual([{ id: 'chat.a', group: 'respond' }]);
    expect(readNoticeCatalog({ events: [] })).toBeNull();
    expect(readNoticeCatalog({ catalog: [{ id: 'chat.a', group: 'respond' }, { id: 'chat.b', group: 'nope' }] })).toBeNull();
    expect(readNoticeCatalog({ catalog: [{ id: 'chat.a', group: 'respond' }, { id: 'chat.a', group: 'respond' }] })).toBeNull();
    expect(readNoticeCatalog({ catalog: Array.from({ length: NOTICE_CATALOG_MAX + 1 }, (_, n) => ({ id: `chat.n${n}`, group: 'session' })) })).toBeNull();
  });

  it('reads an event as the contract says, or not at all', () => {
    expect(readNoticeEvent(event({ conversationId: null, action: 'resend' }))).toEqual(event({ conversationId: null, action: 'resend' }));
    expect(readNoticeEvent(event({ at: 'yesterday' }))).toBeNull();
    expect(readNoticeEvent(event({ noticeId: '<script>' }))).toBeNull();
    expect(readNoticeEvent(event({ group: 'everything' }))).toBeNull();
    expect(readNoticeEvent(event({ params: { tool: 3 } }))).toBeNull();
    expect(readNoticeEvent(event({ params: { tool: 'x'.repeat(201) } }))).toBeNull();
    expect(readNoticeEvent(['shown'])).toBeNull();
  });

  it('keeps the signals once started, reconciles on the schedule, and gives a day\'s findings', async () => {
    const { module, app, listeners, passes } = setUp();
    module.start!();
    expect(passes.map((pass) => pass.id)).toEqual(['notice-log.reconcile', 'notice-log.analyze']);
    const base = { sessionId: 's1', conversationId: 'c1', sentAt: '2026-12-14T03:00:00.000Z', text: '!ls', bang: true, slash: false };
    for (const [stage, seconds] of [['sent', 0], ['flagged', 25], ['confirmed', 40]] as const) {
      listeners[0]!({ ...base, type: 'send', stage, at: new Date(Date.parse(base.sentAt) + seconds * 1000).toISOString() });
    }
    await passes[0]!.run();
    const day = '2026-12-14';
    const read = await request(app).get('/notice-log/findings').query({ day });
    expect(read.body).toMatchObject({ day, noticeIdsSeen: [], findings: [{ rule: 'delivery.false-unconfirmed', sessionId: 's1' }] });
    // A second pass finds nothing new.
    await passes[0]!.run();
    expect((await request(app).get('/notice-log/findings').query({ day })).body.findings).toHaveLength(1);
    expect((await request(app).get('/notice-log/findings').query({ day: '../etc' })).status).toBe(400);

    const cli = await request(app).post('/notice-log/cli').send({ argv: ['findings', day] });
    expect(cli.body.exitCode).toBe(0);
    expect(JSON.parse(cli.body.stdout)).toMatchObject({ day, findings: [{ rule: 'delivery.false-unconfirmed' }] });
    expect((await request(app).post('/notice-log/cli').send({ argv: ['reconcile'] })).body).toEqual({ stdout: `${JSON.stringify({ day, added: 0 })}\n`, exitCode: 0 });
    const usage = await request(app).post('/notice-log/cli').send({ argv: ['wat'] });
    expect(usage.body.exitCode).toBe(2);
    expect(usage.body.stdout).toContain('hestia notice-log findings');
  });

  it('analyzes a day now by `hestia notice-log analyze`, and prints its report', async () => {
    const { module, app, listeners, passes } = setUp();
    module.start!();
    const day = '2026-12-14';
    expect((await request(app).post('/notice-log/cli').send({ argv: ['report'] })).body).toEqual({ stdout: '還沒有分析報告。\n', exitCode: 1 });
    expect((await request(app).post('/notice-log/cli').send({ argv: ['analyze'] })).body).toEqual({ stdout: `${day} 沒有發現，不用分析。\n`, exitCode: 0 });
    listeners[0]!({ sessionId: 's1', conversationId: 'c1', type: 'interaction', at: NOW.toISOString(), kind: 'question', promptId: 'pane-unrecognized:1', unrecognized: true, sample: 'Proceed? (y/n)', runtimeId: 'codex' });
    await passes[0]!.run();
    const dry = await request(app).post('/notice-log/cli').send({ argv: ['analyze', day, '--dry-run'] });
    expect(dry.body.exitCode).toBe(0);
    expect(dry.body.stdout).toContain('試跑');
    expect((await request(app).post('/notice-log/cli').send({ argv: ['report', day] })).body.exitCode).toBe(1);
    const run = await request(app).post('/notice-log/cli').send({ argv: ['analyze', day] });
    expect(run.body.stdout).toContain(`${day} 的通知紀錄分析：1 筆發現、1 個問題`);
    expect(run.body.stdout).toContain('codex 有沒認出來的畫面');
    const printed = await request(app).post('/notice-log/cli').send({ argv: ['report'] });
    expect(printed.body).toEqual({ stdout: run.body.stdout, exitCode: 0 });
    expect((await request(app).post('/notice-log/cli').send({ argv: ['analyze', 'yesterday'] })).body.exitCode).toBe(2);
  });
});
