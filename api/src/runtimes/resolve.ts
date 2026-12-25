import type { ConversationSegment, ManagedSession } from '../records/types.js';
import { getRuntimeDriver } from './index.js';
import { runtimeForProvider, type RuntimeDriver, type RuntimeId } from './types.js';

/**
 * The runtime recorded for a conversation segment, else for the session's
 * active binding. Registry load already applied the documented legacy
 * mapping; this never guesses a runtime from the product provider.
 */
export function recordedRuntimeId(session: ManagedSession, conversation?: ConversationSegment | null): RuntimeId | null {
  if (conversation) return conversation.runtimeId ?? conversation.launchProfile?.runtimeId ?? null;
  return session.runtimeId ?? session.launchProfile?.runtimeId ?? null;
}

/**
 * The driver for a conversation segment (or the session's active binding),
 * only when the recorded runtime belongs to the recorded provider. A
 * mismatch or unknown runtime has no driver: callers must fail closed.
 */
export function recordedRuntime(session: ManagedSession, conversation?: ConversationSegment | null): RuntimeDriver | undefined {
  if (conversation) return segmentRuntime(conversation);
  const runtime = session.runtimeId ?? session.launchProfile?.runtimeId;
  return driverFor(runtime ?? null, session.provider);
}

/** recordedRuntime of one conversation segment, which needs nothing else. */
export function segmentRuntime(conversation: ConversationSegment): RuntimeDriver | undefined {
  return driverFor(conversation.runtimeId ?? conversation.launchProfile?.runtimeId ?? null, conversation.provider);
}

function driverFor(runtimeId: RuntimeId | null, provider: ConversationSegment['provider']): RuntimeDriver | undefined {
  const runtime = runtimeId ? getRuntimeDriver(runtimeId) : undefined;
  return runtime && runtime.provider === provider ? runtime : undefined;
}

/**
 * The CLI a restart is bringing up, once its launch was sent (a /clear, a
 * handoff, a continued conversation): what the pane shows is its, while
 * the session is still bound to the one that left. Undefined when no
 * launch is under way, or its runtime isn't known.
 */
export function startingRuntime(session: ManagedSession): RuntimeDriver | undefined {
  const attempt = session.clearPending;
  if (attempt?.phase !== 'launching') return undefined;
  if (attempt.targetConversationId) {
    const target = session.conversations?.find((conversation) => conversation.id === attempt.targetConversationId);
    return target && segmentRuntime(target);
  }
  const provider = attempt.provider ?? session.provider ?? 'claude';
  return driverFor(attempt.runtimeId ?? runtimeForProvider(provider), provider);
}
