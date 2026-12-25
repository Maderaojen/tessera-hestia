import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { sendError } from '../../../src/http/errors.js';
import { createConversationFindRouter } from '../../../src/extensions/conversation-find/index.js';
import type { ModuleHost, ModuleSession } from '../../../src/module-host/types.js';
import { findNeedle, findPlaces, type FindTurn } from '../../../src/contract/textFind.js';

const turn = (index: number, user: string, assistant: string): FindTurn => ({ index, user: { text: user }, assistant: { text: assistant } });
const stored: Record<string, { projectId: string; turns: FindTurn[] }> = {
  s1: { projectId: 'p1', turns: [turn(0, 'deploy please', 'Deployed with **deploy** script'), turn(1, 'thanks', 'ok')] },
  s2: { projectId: 'p1', turns: [turn(0, 'deploy deploy deploy', '')] },
  s3: { projectId: 'p1', turns: [turn(0, 'nothing here', '')] },
  s4: { projectId: 'p2', turns: [turn(0, 'deploy', '')] },
};
const sessions = {
  async get(id: string) { return stored[id] ? { id, projectId: stored[id].projectId } as ModuleSession : null; },
  async list() { return Object.entries(stored).map(([id, { projectId }]) => ({ id, projectId }) as ModuleSession); },
  async findPlaces(id: string, q: string) { return stored[id] ? findPlaces([{ id: `${id}-c`, turns: stored[id].turns }], findNeedle(q)) : null; },
} as unknown as ModuleHost['sessions'];
const app = express().use('/conversation-find', createConversationFindRouter(sessions, { sendError } as ModuleHost['http']));

describe('GET /conversation-find', () => {
  it('answers every place in the session, its total, and the project\'s other sessions that have it, the most first', async () => {
    const response = await request(app).get('/conversation-find').query({ q: ' DEPLOY ', sessionId: 's1' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      places: [
        { conversationId: 's1-c', turnIndex: 0, part: 'user', followUpIndex: null, count: 1 },
        { conversationId: 's1-c', turnIndex: 0, part: 'assistant', followUpIndex: null, count: 2 },
      ],
      total: 3,
      others: [{ sessionId: 's2', count: 3 }],
      moreSessions: 0,
    });
  });

  it('refuses a blank or too long query, and says when the session is not there', async () => {
    expect((await request(app).get('/conversation-find').query({ q: '   ', sessionId: 's1' })).status).toBe(400);
    expect((await request(app).get('/conversation-find').query({ q: 'x'.repeat(129), sessionId: 's1' })).status).toBe(400);
    expect((await request(app).get('/conversation-find').query({ q: 'x' })).status).toBe(400);
    expect(await request(app).get('/conversation-find').query({ q: 'x', sessionId: 'gone' })).toMatchObject({ status: 404, body: { code: 'session_not_found' } });
  });
});
