import { Router } from 'express';
import type { ConversationCompaction, ConversationCompactionList, ConversationCompactionSummary } from '../../contract/compactions.js';
import type { ModuleCompaction, ModuleHost } from '../../module-host/types.js';

// Behind the API's own authentication, as the session's own routes are.
export type CompactionsDeps = {
  /** Where the conversation's CLI compacted it; null: no such session or conversation. */
  compactions(sessionId: string, conversationId: string): Promise<ModuleCompaction[] | null>;
  http: ModuleHost['http'];
};

/** What the list says of one: the summary itself only by asking for it (it can run to tens of thousands of characters). */
export function listed(compaction: ModuleCompaction): ConversationCompaction {
  return { id: compaction.id, at: compaction.at, superseded: compaction.summary === null, summaryChars: compaction.summary?.length ?? null };
}

export function createCompactionsRouter(deps: CompactionsDeps): Router {
  const router = Router();
  async function read(req: { params: Record<string, string>; query: Record<string, unknown> }, res: Parameters<ModuleHost['http']['sendError']>[0]): Promise<ModuleCompaction[] | null> {
    const conversationId = typeof req.query.conversation === 'string' ? req.query.conversation : '';
    if (!conversationId) {
      deps.http.sendError(res, 400, 'invalid_request', 'conversation is required');
      return null;
    }
    const found = await deps.compactions(String(req.params.sessionId), conversationId);
    if (!found) deps.http.sendError(res, 404, 'not_found', 'not found');
    return found;
  }
  router.get('/:sessionId', async (req, res) => {
    const found = await read(req, res);
    if (found) res.json({ compactions: found.map(listed) } satisfies ConversationCompactionList);
  });
  router.get('/:sessionId/:compactionId', async (req, res) => {
    const found = await read(req, res);
    if (!found) return;
    const compaction = found.find((candidate) => candidate.id === req.params.compactionId);
    if (!compaction) {
      deps.http.sendError(res, 404, 'not_found', 'not found');
      return;
    }
    res.json({ id: compaction.id, at: compaction.at, summary: compaction.summary } satisfies ConversationCompactionSummary);
  });
  return router;
}
