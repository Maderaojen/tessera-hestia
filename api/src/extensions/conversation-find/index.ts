import { Router } from 'express';
import { z } from 'zod';
import { CONVERSATION_FIND_CAPABILITY, CONVERSATION_FIND_MAX_OTHERS, CONVERSATION_FIND_MODULE_ID, type ConversationFindResponse } from '../../contract/conversationFind.js';
import { FIND_MAX_QUERY, findNeedle } from '../../contract/textFind.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { SESSION_ID_MAX_CHARS } from '../../contract/sessionId.js';

// The find bar over the chat, the host's half: GET /api/conversation-find?q=&sessionId= answers every message of the
// session where the words are and how many times — its earlier turns and
// conversations too, which the chat hasn't loaded — and the same project's
// other sessions that have them, the most first. Counted as find counts
// (contract/textFind.ts: the text as shown), read from the sessions as they
// are stored; nothing kept. A built-in module (ADR 0044), capability
// conversation_find. Taking it out (this folder, its line in main.ts)
// leaves the bar counting what the chat has loaded, without other sessions.

const query = z.object({
  q: z.string().refine((value) => findNeedle(value) !== '' && Array.from(value).length <= FIND_MAX_QUERY),
  sessionId: z.string().min(1).max(SESSION_ID_MAX_CHARS),
});

export function createConversationFindRouter(sessions: ModuleHost['sessions'], { sendError }: ModuleHost['http']): Router {
  const router = Router();
  router.get('/', async (req, res) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'invalid find query');
      return;
    }
    const { q, sessionId } = parsed.data;
    const [session, places] = await Promise.all([sessions.get(sessionId), sessions.findPlaces?.(sessionId, q) ?? null]);
    if (!session || !places) {
      sendError(res, 404, 'session_not_found', 'session not found');
      return;
    }
    const counted: ConversationFindResponse['others'] = [];
    for (const other of await sessions.list()) {
      if (other.id === sessionId || other.projectId !== session.projectId) continue;
      const count = ((await sessions.findPlaces?.(other.id, q)) ?? []).reduce((sum, place) => sum + place.count, 0);
      if (count) counted.push({ sessionId: other.id, count });
    }
    counted.sort((a, b) => b.count - a.count || a.sessionId.localeCompare(b.sessionId));
    const answer: ConversationFindResponse = {
      places,
      total: places.reduce((sum, place) => sum + place.count, 0),
      others: counted.slice(0, CONVERSATION_FIND_MAX_OTHERS),
      moreSessions: Math.max(0, counted.length - CONVERSATION_FIND_MAX_OTHERS),
    };
    res.json(answer);
  });
  return router;
}

export function createConversationFindModule(host: ModuleHost): HestiaModule {
  return {
    id: CONVERSATION_FIND_MODULE_ID,
    capabilities: [CONVERSATION_FIND_CAPABILITY],
    routes: [{ path: '/conversation-find', router: createConversationFindRouter(host.sessions, host.http) }],
  };
}
