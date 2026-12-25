import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../src/auth/index.js';
import { createApp } from '../../src/server.js';
import type { ConversationSegment, ManagedSession } from '../../src/records/types.js';

vi.mock('../../src/registry/index.js', () => ({
  getSession: vi.fn(),
  getConversation: vi.fn(),
  listSessions: vi.fn(async () => []),
  reconcile: vi.fn(async () => {}),
}));
const registry = await import('../../src/registry/index.js');

const TOOL_TOKEN = 'tool-token-for-tests';
const SCREEN = { at: '2026-11-09T08:43:16.000Z', text: 'SessionEnd hook failed\nResume this session with:' };
const session = { id: 'sess-1', cwd: '/w', status: 'idle' } as unknown as ManagedSession;
const ended = (exitScreen?: typeof SCREEN) => ({ id: 'conv-1', endReason: 'cli_exit', ...(exitScreen ? { exitScreen } : {}) }) as unknown as ConversationSegment;
const url = '/api/sessions/sess-1/conversations/conv-1/exit-screen';
let login: string;

beforeEach(() => {
  login = `Bearer ${auth.issueSessionToken()}`;
  auth.__setLocalToolTokenForTests(TOOL_TOKEN);
  vi.mocked(registry.getSession).mockResolvedValue(session);
  vi.mocked(registry.getConversation).mockResolvedValue(ended(SCREEN));
});
afterEach(() => {
  auth.__setLocalToolTokenForTests(null);
  vi.clearAllMocks();
});

describe('GET …/conversations/:conversationId/exit-screen', () => {
  it('gives the user the terminal as the CLI left it', async () => {
    const res = await request(createApp()).get(url).set('Authorization', login);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(SCREEN);
  });

  it('is not for the CLI\'s own token: a terminal can show anything', async () => {
    const res = await request(createApp()).get(url).set('X-Hestia-Token', TOOL_TOKEN);
    expect(res.status).not.toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('SessionEnd');
  });

  it('says so when nothing was kept', async () => {
    vi.mocked(registry.getConversation).mockResolvedValue(ended());
    const res = await request(createApp()).get(url).set('Authorization', login);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('exit_screen_not_found');
  });
});
