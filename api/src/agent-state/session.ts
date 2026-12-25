import type { AgentStateReading } from '../contract/agentState.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import { findActiveConversation, type ManagedSession } from '../records/types.js';
import { deriveAgentState } from './derive.js';

/** A session's agent state, with whether its CLI's screen is read (session-dto/index.ts). */
export function agentStateOfSession(session: ManagedSession, now = Date.now()): AgentStateReading | null {
  const conversation = findActiveConversation(session);
  const adapter = recordedRuntime(session, conversation && conversation.provider === session.provider ? conversation : null);
  return deriveAgentState(session, { screenReadable: !!adapter?.paneShowsBusy, now });
}
