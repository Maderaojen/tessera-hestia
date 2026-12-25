import path from 'node:path';
import { CONVERSATION_SEARCH_CAPABILITY, CONVERSATION_SEARCH_MODULE_ID } from '../../contract/conversationSearch.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createConversationSearchRouter } from './router.js';
import { createConversationSearch } from './search.js';

// AI 查詢: finding conversations by what they are about, on the AI-assist
// account,
// as a built-in module (ADR 0044, ADR 0070). Only when asked; nothing in the background
// and nothing stored. Route under /api/conversation-search, capability
// conversation_search. Taking it out (this folder, its lines in main.ts and
// i18n/messages.ts) leaves the keyword search as it is.

export function createConversationSearchModule(host: ModuleHost): HestiaModule {
  const search = createConversationSearch({
    sessions: host.sessions,
    processor: host.processors.cli,
    locale: host.locale,
    runnerRoot: path.join(host.stateDir, 'conversation-search-runner'),
  });
  return {
    id: CONVERSATION_SEARCH_MODULE_ID,
    capabilities: [CONVERSATION_SEARCH_CAPABILITY],
    routes: [{ path: '/conversation-search', router: createConversationSearchRouter(search, host.http) }],
  };
}
