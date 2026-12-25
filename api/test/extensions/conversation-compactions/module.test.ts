import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createConversationCompactionsModule } from '../../../src/extensions/conversation-compactions/index.js';
import { sendError } from '../../../src/http/errors.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import type { ModuleCompaction, ModuleHost } from '../../../src/module-host/types.js';
import { apiMeta } from '../../../src/routes/meta.js';

// The conversation-compactions module as the core sees it: its capability
// and its routes over the host's sessions.compactions.
const KEPT: ModuleCompaction = { id: 'agy-step-9', at: '2026-12-03T22:55:16.515Z', summary: '### 1. Task Overview\nkept' };
const REPLACED: ModuleCompaction = { id: 'agy-step-5', at: '2026-12-03T06:27:27.808Z', summary: null };

function app() {
  const host = {
    sessions: { compactions: async (id: string, conversationId: string) => (id === 's1' && conversationId === 'c1' ? [REPLACED, KEPT] : null) },
    http: { sendError },
  } as unknown as ModuleHost;
  const route = createConversationCompactionsModule(host).routes[0]!;
  return express().use(route.path, route.router);
}

describe('the conversation-compactions module', () => {
  it('declares conversation_compactions only while loaded', () => {
    expect(apiMeta([createConversationCompactionsModule(createModuleHost())]).capabilities).toContain('conversation_compactions');
    expect(apiMeta([]).capabilities).not.toContain('conversation_compactions');
  });

  it('lists where the conversation was compacted, without the summaries themselves', async () => {
    const res = await request(app()).get('/compactions/s1?conversation=c1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ compactions: [
      { id: 'agy-step-5', at: '2026-12-03T06:27:27.808Z', superseded: true, summaryChars: null },
      { id: 'agy-step-9', at: '2026-12-03T22:55:16.515Z', superseded: false, summaryChars: 25 },
    ] });
  });

  it('gives one summary when asked; a replaced one has none', async () => {
    expect((await request(app()).get('/compactions/s1/agy-step-9?conversation=c1')).body).toEqual({ id: 'agy-step-9', at: '2026-12-03T22:55:16.515Z', summary: '### 1. Task Overview\nkept' });
    expect((await request(app()).get('/compactions/s1/agy-step-5?conversation=c1')).body.summary).toBeNull();
  });

  it('no such session, conversation or compaction: 404; no conversation given: 400', async () => {
    expect((await request(app()).get('/compactions/s2?conversation=c1')).status).toBe(404);
    expect((await request(app()).get('/compactions/s1?conversation=c9')).status).toBe(404);
    expect((await request(app()).get('/compactions/s1/nope?conversation=c1')).status).toBe(404);
    expect((await request(app()).get('/compactions/s1')).status).toBe(400);
  });
});
