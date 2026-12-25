import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { issueSessionToken } from '../../../src/auth/index.js';
import { createScrollReportModule } from '../../../src/extensions/scroll-report/index.js';
import { createScrollReportRouter } from '../../../src/extensions/scroll-report/router.js';
import { scrollReportStore } from '../../../src/extensions/scroll-report/store.js';
import { sendError } from '../../../src/http/errors.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { apiMeta } from '../../../src/routes/meta.js';
import { createApp } from '../../../src/server.js';

// Reports of a chat that won't scroll.

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'hestia-scroll-report-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const report = (n: number) => ({ id: id(n), at: `2026-12-25T08:00:0${n}.000Z`, sessionId: 's1', trigger: 'detected', data: { v: 1, top: 120 } });
const app = (max?: number) => express().use(express.json()).use('/scroll-reports', createScrollReportRouter({
  store: scrollReportStore(root, max), sessionExists: async (session) => session === 's1', http: { sendError }, requireLogin: (_req, _res, next) => next(),
}));

describe('scroll reports', () => {
  it('keeps one as it came, once however often it is sent', async () => {
    const server = app();
    expect((await request(server).post('/scroll-reports').send(report(1)).expect(201)).body).toEqual({ id: id(1) });
    await request(server).post('/scroll-reports').send(report(1)).expect(201);
    const files = await readdir(root);
    expect(files).toEqual([`2026-12-25T08-00-01-000Z-${id(1)}.json`]);
    expect(JSON.parse(await readFile(path.join(root, files[0]!), 'utf8'))).toEqual(report(1));
  });

  it('keeps the newest ones only', async () => {
    const server = app(2);
    for (const n of [1, 2, 3]) await request(server).post('/scroll-reports').send(report(n)).expect(201);
    expect((await readdir(root)).map((name) => name.slice(17, 19)).sort()).toEqual(['02', '03']);
  });

  it('refuses a name that is no id or time, and a session it does not have', async () => {
    const server = app();
    await request(server).post('/scroll-reports').send({ ...report(1), id: '../../x' }).expect(400);
    await request(server).post('/scroll-reports').send({ ...report(1), at: '../x' }).expect(400);
    await request(server).post('/scroll-reports').send({ ...report(1), sessionId: 'gone' }).expect(404);
    // As long as every other route takes one (records/ids.ts), looked up and not there; past it, refused.
    await request(server).post('/scroll-reports').send({ ...report(1), sessionId: 's'.repeat(256) }).expect(404);
    await request(server).post('/scroll-reports').send({ ...report(1), sessionId: 's'.repeat(257) }).expect(400);
    expect(await readdir(root)).toEqual([]);
  });

  it('is there, behind a login, only with the module', async () => {
    const module = createScrollReportModule(createModuleHost());
    expect(apiMeta([module]).capabilities).toContain('scroll_report');
    expect(apiMeta().capabilities).not.toContain('scroll_report');
    expect((await request(createApp({ modules: [module] })).post('/api/scroll-reports').send(report(1))).status).toBe(401);
    expect((await request(createApp()).post('/api/scroll-reports').set('Authorization', `Bearer ${issueSessionToken()}`).send(report(1))).status).toBe(404);
  });
});
