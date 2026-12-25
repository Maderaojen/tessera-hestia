import { RECAP_CAPABILITIES } from '../../contract/recap.js';
import type { HestiaModule, ModuleHost, ModuleStreamEvent } from '../../module-host/types.js';
import { observeRecap } from './events.js';
import { recapRouter, sessionRecapRouter } from './router.js';
import { createRecap, recapHost } from './wiring.js';

// Conversation recaps, on the host's
// ports only (ModuleHost: conversations, dialogue, assist, processors): for each
// conversation, a short list of what the user asked for and how far each
// got, kept up to date in the background on the AI-assist account. It
// serves GET/PUT /recap/settings, GET /recap/profiles and /recap/models,
// GET /sessions/:id/recaps and the recap routes under
// /sessions/:id/conversations/:conversationId; adds the `recap` events to
// the session streams for a client that asks (`include=recap`,
// HestiaModule.streamEvents); and tells the core where a conversation's
// recap file is (HestiaModule.conversationRecaps), which the briefs of a
// branch line, a delegation and a handoff point at. Taking it out (this
// folder, its tests, its prompt file i18n/prompts/recap.json and its tagged
// lines in main.ts and i18n/messages.ts) leaves everything else working:
// no `recap` capability, so the app shows no recap; the streams send no
// recap events; the briefs leave the recap out. Recap files already on
// disk stay where they are (dialogue/…/<conversation>.recap.json).
export function createRecapModule(host: ModuleHost): HestiaModule | null {
  const ports = recapHost(host);
  if (!ports) {
    console.error('[recap] not loaded: the host lacks the ports it needs (conversations, dialogue, assist, processors.cliOn)');
    return null;
  }
  const recap = createRecap(ports);
  return {
    id: 'recap',
    capabilities: RECAP_CAPABILITIES,
    routes: [
      { path: '/recap', router: recapRouter(host.http, recap.scheduler) },
      { path: '/sessions', router: sessionRecapRouter(host.http, recap.scheduler) },
    ],
    streamEvents: [{ include: 'recap', observe: (listener: (event: ModuleStreamEvent) => void) => observeRecap(listener) }],
    conversationRecaps: { file: recap.store.existingFile },
    start() {
      recap.start();
    },
  };
}
