import { lifecycleEvents } from '../cli-events/index.js';
import * as registry from '../registry/index.js';
import { activeConversation } from '../sync/binding.js';
import type { ManagedSession } from '../records/types.js';
import { agentHookReading, sameHookReading } from './hook.js';

// What the agent in a session is doing, in the one set every CLI is put
// into (ADR 0078 §2, docs/specs/agent-state.md; the set is the contract's
// agentState.ts): working, waiting for you, stuck, done, idle — or unknown
// when nothing that tells can be read.
//
//   derive.ts  the rules, over Hestia's own types only
//   hook.ts    what the CLI's hook last said of its turns (cli-events/)
//   session.ts a session's state, for the DTO (light: no registry)
//
// Each CLI's own formats stay in its adapters: hook lines in
// cli-events/<cli>.ts, transcripts in providers/, screens in
// providers/*-pane.ts through the multiplexer (ADR 0079). Used by:
// session-dto/index.ts (SessionDto.agentState) and polling/index.ts (the hook step).
// Removing it: drop the step and the DTO field; clients fall back to
// `activity` through the contract's agentStateOf.

export { deriveAgentState, FIRST_LOOK_MS, type AgentStateContext, type AgentStateInput } from './derive.js';
export { agentHookReading, type AgentHookReading } from './hook.js';
export { agentStateOfSession } from './session.js';

/** The poller's step: what the hook last said, written only when it changes (every write is pushed). */
export async function refreshAgentHook(session: ManagedSession): Promise<void> {
  const running = session.status === 'ready' && !!session.provider;
  const reading = running ? agentHookReading(await lifecycleEvents(activeConversation(session))) : null;
  if (sameHookReading(session.agentHook, reading)) return;
  await registry.updateSession(session.id, { agentHook: reading });
}
