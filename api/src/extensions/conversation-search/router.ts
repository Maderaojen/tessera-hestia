import { Router } from 'express';
import { z } from 'zod';
import { CONVERSATION_SEARCH_MAX_QUERY } from '../../contract/conversationSearch.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { ConversationSearch } from './search.js';
import { SESSION_ID_MAX_CHARS } from '../../contract/sessionId.js';

// POST /conversation-search/query, given up on (the CLI stopped) when the
// one asking goes away.

const queryBody = z.object({
  text: z.string().transform((value) => value.trim().normalize('NFC')).pipe(z.string().min(1).refine((value) => Array.from(value).length <= CONVERSATION_SEARCH_MAX_QUERY)),
  sessionId: z.string().min(1).max(SESSION_ID_MAX_CHARS).optional(),
}).strict();

export function createConversationSearchRouter(search: ConversationSearch, { sendError }: ModuleHost['http']): Router {
  const router = Router();
  router.post('/query', async (req, res) => {
    const parsed = queryBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'invalid search question');
      return;
    }
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    const outcome = await search.search(parsed.data.text, { signal: abort.signal, ...(parsed.data.sessionId ? { sessionId: parsed.data.sessionId } : {}) });
    if (outcome.ok) {
      res.json(outcome.response);
      return;
    }
    if (outcome.code === 'assist_failed') sendError(res, 502, 'assist_failed', `search failed: ${outcome.reason}`, { reason: outcome.reason });
    else if (outcome.code === 'assist_no_account') sendError(res, 409, 'assist_no_account', 'no AI-assist account and model picked');
    // cancelled: no one is there to answer.
  });
  return router;
}
