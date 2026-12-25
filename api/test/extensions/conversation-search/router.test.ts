import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { sendError } from '../../../src/http/errors.js';
import { createConversationSearchRouter } from '../../../src/extensions/conversation-search/router.js';
import type { ConversationSearch } from '../../../src/extensions/conversation-search/search.js';

const app = (search: ConversationSearch['search']) => express().use(express.json()).use('/conversation-search', createConversationSearchRouter({ search }, { sendError }));

describe('/conversation-search/query', () => {
  it('answers what it found, or the code for why not', async () => {
    const search = vi.fn<ConversationSearch['search']>()
      .mockResolvedValueOnce({ ok: true, response: { results: [], keywords: ['login'] } })
      .mockResolvedValueOnce({ ok: false, code: 'assist_no_account' })
      .mockResolvedValueOnce({ ok: false, code: 'assist_failed', reason: 'invalid_output' });
    const server = app(search);
    expect((await request(server).post('/conversation-search/query').send({ text: '  登入  ', sessionId: 's1' })).body).toEqual({ results: [], keywords: ['login'] });
    expect(search).toHaveBeenCalledWith('登入', expect.objectContaining({ sessionId: 's1' }));
    expect(await request(server).post('/conversation-search/query').send({ text: 'x' })).toMatchObject({ status: 409, body: { code: 'assist_no_account' } });
    expect(await request(server).post('/conversation-search/query').send({ text: 'x' })).toMatchObject({ status: 502, body: { code: 'assist_failed', params: { reason: 'invalid_output' } } });
  });

  it('refuses an empty or too long question', async () => {
    const server = app(vi.fn());
    expect((await request(server).post('/conversation-search/query').send({ text: '   ' })).status).toBe(400);
    expect((await request(server).post('/conversation-search/query').send({ text: 'x'.repeat(501) })).status).toBe(400);
    expect((await request(server).post('/conversation-search/query').send({ text: 'x', other: 1 })).status).toBe(400);
  });
});
