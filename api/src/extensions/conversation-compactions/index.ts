import { CONVERSATION_COMPACTIONS_CAPABILITY, CONVERSATION_COMPACTIONS_MODULE_ID } from '../../contract/compactions.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createCompactionsRouter } from './router.js';

// Where a conversation's CLI compacted it (docs/specs/conversation-compactions.md
// 「移除方式」), as a built-in module (ADR 0044, ADR 0070). Hooked in at: the
// host's sessions.compactions (the CLI's adapter reads its transcript,
// providers/*.ts parseCompactions; never a provider's name here); its
// routes under /api/compactions; its capability conversation_compactions.
// Taking it out (this folder, its line in main.ts) leaves the chat without
// the lines; nothing else reads it.
export function createConversationCompactionsModule(host: ModuleHost): HestiaModule {
  // A host without it (older than 2026-12-04) knows of none.
  const read = host.sessions.compactions?.bind(host.sessions) ?? (async () => []);
  return {
    id: CONVERSATION_COMPACTIONS_MODULE_ID,
    capabilities: [CONVERSATION_COMPACTIONS_CAPABILITY],
    routes: [{ path: '/compactions', router: createCompactionsRouter({ compactions: (id, conversationId) => read(id, conversationId), http: host.http }) }],
  };
}
