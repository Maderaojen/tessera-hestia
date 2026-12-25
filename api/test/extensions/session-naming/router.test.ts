import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { Namer } from '../../../src/extensions/session-naming/namer.js';
import { sendError } from '../../../src/http/errors.js';
import { createSessionNamingRouter } from '../../../src/extensions/session-naming/router.js';

const fakeNamer = (suggest: Namer['suggest']): Namer => ({
  start: () => {}, stop: () => {}, tick: async () => {}, suggest,
  getSettings: async () => ({ auto: true }),
  updateSettings: async (settings) => settings,
});
const app = (namer: Namer) => express().use(express.json()).use('/session-naming', createSessionNamingRouter(namer, { sendError }));

describe('/session-naming', () => {
  it('answers names, or the code for why not', async () => {
    const suggest = vi.fn<Namer['suggest']>()
      .mockResolvedValueOnce({ ok: true, titles: ['a', 'b'] })
      .mockResolvedValueOnce({ ok: false, code: 'assist_no_account' })
      .mockResolvedValueOnce({ ok: false, code: 'assist_failed', reason: 'run_timeout' })
      .mockResolvedValueOnce({ ok: false, code: 'not_found' });
    const server = app(fakeNamer(suggest));
    expect((await request(server).post('/session-naming/sessions/s1/suggest')).body).toEqual({ titles: ['a', 'b'] });
    expect((await request(server).post('/session-naming/sessions/s1/suggest'))).toMatchObject({ status: 409, body: { code: 'assist_no_account' } });
    expect((await request(server).post('/session-naming/sessions/s1/suggest'))).toMatchObject({ status: 502, body: { code: 'assist_failed', params: { reason: 'run_timeout' } } });
    expect((await request(server).post('/session-naming/sessions/gone/suggest')).status).toBe(404);
  });

  it('keeps the setting, and refuses anything else', async () => {
    const server = app(fakeNamer(async () => ({ ok: true, titles: [] })));
    expect((await request(server).get('/session-naming/settings')).body).toEqual({ auto: true });
    expect((await request(server).put('/session-naming/settings').send({ auto: false })).body).toEqual({ auto: false });
    expect((await request(server).put('/session-naming/settings').send({ auto: 'no' })).status).toBe(400);
  });
});
