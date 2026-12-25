import { CONTINUITY_CAPABILITIES } from '../../contract/continuity.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { continuityDefaultsRouter, sessionContinuityRouter } from './router.js';
import { backfillSegmentHandoffs } from './segment-backfill.js';
import { continuityHost, createContinuityOn } from './wiring.js';

// Carrying a conversation on after a usage limit:
// waiting for the reset and sending the carry-on, or handing the session to
// another account's CLI with a brief. It reads the CLIs' limit hits and
// records the accounts they put over their limit (account-status/limits.ts),
// tells delegation when it holds a session (ModuleHost.sessions.registerHold), and
// serves GET/PUT /continuity and /sessions/:id/continuity. Taking it out
// (this folder, its tests, its text files and its tagged lines in main.ts
// and i18n/messages.ts) leaves branch lines, delegation and picking an
// account working: they read limits and holds from the core, which then
// has none.

/** null: a host without the ports it can't do without (continuityHost). */
export function createContinuityModule(given: ModuleHost): HestiaModule | null {
  const host = continuityHost(given);
  if (!host) return null;
  const continuity = createContinuityOn(host);
  return {
    id: 'continuity',
    capabilities: CONTINUITY_CAPABILITIES,
    routes: [
      { path: '/continuity', router: continuityDefaultsRouter(host, continuity) },
      { path: '/sessions', router: sessionContinuityRouter(host, continuity) },
    ],
    start() {
      host.sessions.registerHold(async (sessionId) => {
        const view = await continuity.getSession(sessionId);
        return { busy: !!(view.pending || view.handoff), waitingUntil: view.pending?.wakeAt ?? null };
      });
      void continuity.start(host.schedule).catch((err: unknown) => console.error('[continuity] start failed', err));
      void backfillSegmentHandoffs(host.conversations).then(
        (filled) => { if (filled) console.log(`[continuity] recorded the handoff on ${filled} older conversation(s)`); },
        (err: unknown) => console.error('[continuity] could not record handoffs on older conversations', err),
      );
    },
  };
}
