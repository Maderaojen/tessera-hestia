import * as registry from '../registry/index.js';
import { answerLaunchScreen, readLaunchScreen, paneTail, type LaunchScreenKind } from '../runtimes/launch-screen.js';
import { recordedRuntime, segmentRuntime } from '../runtimes/resolve.js';
import type { StartupAnswer } from '../runtimes/startup-prompt-menu.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import { activeConversation } from '../sync/binding.js';
import * as multiplexer from '../multiplexer/index.js';
import type { ManagedSession } from '../records/types.js';
import { UNKNOWN_NOTICE_MS, type ScreenReading } from './decide.js';
import { noteUnknownScreen } from '../runtimes/unknown-screens.js';
import { emitLaunchScreen } from '../signals/index.js';

// The launch guard's looks at a real pane (ADR 0030), one implementation
// for every caller: spawn's wiring and the module host both pass these as
// their ports.

// The runtime of the CLI on screen; once it has quit, of the conversation
// it was on (whose screen it left behind).
function screenRuntime(session: ManagedSession): RuntimeDriver | undefined {
  const active = activeConversation(session);
  if (active) return recordedRuntime(session, active);
  const last = [...(session.conversations ?? [])].reverse().find((conversation) => conversation.provider);
  return last ? segmentRuntime(last) : undefined;
}

// Since when each session's pane has read as unknown, and whether it was
// kept (unknown-screens.ts): once it has been unknown as long as the user
// is told about it (decide.ts UNKNOWN_NOTICE_MS), it is kept, once.
const unknownSince = new Map<string, { since: number; kept: boolean }>();

/** One look at the session's pane, read as a launch screen; null when it can't be read. */
export async function readScreen(sessionId: string, now = Date.now()): Promise<ScreenReading | null> {
  const session = await registry.getSession(sessionId);
  const runtime = session ? screenRuntime(session) : undefined;
  if (!session || !runtime) return null;
  const pane = await multiplexer.readScreen(session.tmuxName).catch(() => null);
  if (pane === null) return null;
  // A menu no catalog lists is the user's at once (launch-screen-policy.ts), and kept.
  const screen = readLaunchScreen(runtime, pane, { unlisted: true });
  if (screen.kind === 'unlisted_menu') noteUnknownScreen(session, runtime, pane);
  if (screen.kind !== 'unknown') {
    unknownSince.delete(sessionId);
    emitLaunchScreen(session, runtime, 'guard', screen.kind, 'id' in screen ? screen.id : null, screen.kind === 'unlisted_menu' ? pane : null);
  } else {
    const seen = unknownSince.get(sessionId) ?? { since: now, kept: false };
    unknownSince.set(sessionId, seen);
    if (!seen.kept && now - seen.since > UNKNOWN_NOTICE_MS) {
      seen.kept = true;
      noteUnknownScreen(session, runtime, pane);
      emitLaunchScreen(session, runtime, 'guard', screen.kind, null, pane);
    }
  }
  return { screen, tail: paneTail(pane) };
}

/**
 * Answers the CLI's launch screen of this kind the way its catalog entry
 * says (Codex's update menu: its own Esc; answerLaunchScreen). 'unsure':
 * nothing was confirmed.
 */
export async function answerScreen(sessionId: string, kind: LaunchScreenKind, choice: string): Promise<StartupAnswer> {
  const session = await registry.getSession(sessionId);
  const runtime = session ? screenRuntime(session) : undefined;
  if (!session || !runtime) return 'unsure';
  return answerLaunchScreen(
    { capture: () => multiplexer.readScreen(session.tmuxName), sendKey: (key) => multiplexer.sendKey(session.tmuxName, key) },
    runtime,
    kind,
    choice,
  ).catch(() => 'unsure' as const);
}
