import type { ModuleRelayRequest, ModuleRelaySettled, ModuleSessionRelay } from './types.js';

// Hestia's own word typed into a session (ModuleHost.sessions.relay, ADR
// 0107): the very queue `hestia agent tell` goes through — kept on disk,
// typed once the session's CLI is idle, read back, a restart in between
// losing nothing — which a module keeps (a module's `sessionRelay`,
// types.ts; today the session-mention extension's). A module asking only
// knows this socket: it can't import another module. How each one ended
// (typed in, or dropped: the session gone, its CLI ended, never arrived)
// is told to every listener (`onRelaySettled`), with the asker's own tag,
// so an asker restarted in between still knows what it was for.
// None registered (session-mention turned off): `relay_unavailable`, and
// the asker does without.

let relayer: ModuleSessionRelay | null = null;
const listeners = new Set<(settled: ModuleRelaySettled) => void>();

function tell(settled: ModuleRelaySettled): void {
  for (const listener of listeners) {
    try {
      listener(settled);
    } catch (err) {
      console.error('[module-host] a relay listener failed', err);
    }
  }
}

/** Makes `relay` the one that queues Hestia's words, until the returned function is called. */
export function addSessionRelay(relay: ModuleSessionRelay): () => void {
  relayer = relay;
  relay.onSettled(tell);
  return () => {
    if (relayer === relay) relayer = null;
  };
}

/** Queues `text` for the session; a refusal says why (no relayer: relay_unavailable). */
export async function relayToSession(to: string, text: string, options: ModuleRelayRequest): Promise<{ ok: true; id: string } | { ok: false; code: string }> {
  if (!relayer) return { ok: false, code: 'relay_unavailable' };
  return relayer.relay({ to, text, ...options });
}

/** Hears how each of Hestia's queued words ended; returns the unsubscribe. */
export function onRelaySettled(listener: (settled: ModuleRelaySettled) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
