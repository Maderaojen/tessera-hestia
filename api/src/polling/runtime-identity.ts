import { RUNTIME_IDENTITY_WARN_AFTER_MS } from '../config.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import * as registry from '../registry/index.js';
import * as multiplexer from '../multiplexer/index.js';
import { inTransition } from '../records/types.js';
import { activeConversation } from '../sync/binding.js';
import { refreshStartupPrompt } from '../sync/startupPrompt.js';

// Per session+conversation: when the runtime identity was first seen
// unobservable, and whether that has been warned about. The poller retries
// every tick; the log fires once, and only if the state persists.
const unobservableIdentity = new Map<string, { since: number; warned: boolean }>();

export async function observeRuntimeIdentity(sessionId: string): Promise<void> {
  const session = await registry.getSession(sessionId);
  const conversation = session && activeConversation(session);
  if (!session || !conversation || session.providerSessionId !== null || session.status === 'dead' || inTransition(session)) return;
  const runtime = recordedRuntime(session, conversation);
  if (!runtime || !conversation.launchProfile || runtime.identity.kind !== 'observed_after_start') return;
  const pid = await multiplexer.runtimePid(session.tmuxName, runtime.processIdentity);
  if (pid === null) return;
  const observation = await runtime.identity.observe({ pid, profile: conversation.launchProfile, startedAt: conversation.startedAt });
  const key = `${session.id}:${conversation.id}`;
  if (observation.status === 'resolved') {
    // While a start-up prompt is up the CLI has no conversation of its own
    // yet: whatever it has open is someone else's (Agy 1.2.12 opens an old
    // one behind its trust prompt). Read after observing, so a prompt drawn
    // meanwhile is caught too; the prompt is recorded as a side effect.
    if (runtime.launchScreens?.length && await refreshStartupPrompt(session, runtime)) return;
    unobservableIdentity.delete(key);
    await registry.bindObservedSessionId(session.id, conversation.id, runtime.runtimeId, observation.providerSessionId);
    return;
  }
  if (observation.status !== 'unobservable') return;
  // A freshly started CLI may open its evidence a moment later; only a
  // persistent absence is reported.
  const seen = unobservableIdentity.get(key) ?? { since: Date.now(), warned: false };
  unobservableIdentity.set(key, seen);
  if (!seen.warned && Date.now() - seen.since >= RUNTIME_IDENTITY_WARN_AFTER_MS) {
    seen.warned = true;
    console.warn(`[polling] session ${session.id} ${runtime.runtimeId} pid ${pid} ${observation.reason}; session id stays unbound`);
  }
}
