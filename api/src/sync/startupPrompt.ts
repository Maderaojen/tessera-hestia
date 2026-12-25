import { noteUnknownScreen } from '../runtimes/unknown-screens.js';
import { emitLaunchScreen } from '../signals/index.js';
import * as registry from '../registry/index.js';
import { answerLaunchScreen, isShownScreen, readLaunchScreen, type LaunchScreenKind, type ShownScreen } from '../runtimes/launch-screen.js';
import { screenBlocksInput } from '../runtimes/launch-screen-policy.js';
import type { StartupAnswer } from '../runtimes/startup-prompt-menu.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';
import { cliOpening, type ConversationSegment, type ManagedSession } from '../records/types.js';

// The launch screen a session's CLI is stopped at (ADR 0046), as
// session.startupPrompt: every screen in its driver's catalog that nothing
// may be typed into — its trust prompt, an update menu, sign-in, … — and a
// menu no catalog lists (unlisted_menu, with its question and options), so
// sends are held back and the chat shows it with the answers the app can
// give (session-dto/index.ts, recordedScreenChoices).

/** Whether the runtime's catalog has any screen it can tell on a pane. */
function hasLaunchScreens(runtime: RuntimeDriver | undefined): boolean {
  return !!runtime?.launchScreens?.some((spec) => spec.menu || spec.detect);
}

/**
 * Whether a launch screen can still be on screen: until this start of the
 * CLI was seen at its input box (cliOpening) — a continued conversation's as
 * much as a new one's — while its conversation has no transcript, or while
 * one is already recorded. Keeps pane reads off ordinary running sessions.
 */
export function startupPromptPossible(session: ManagedSession, conversation: ConversationSegment | undefined, runtime: RuntimeDriver | undefined): boolean {
  if (!hasLaunchScreens(runtime) || session.status !== 'ready' || session.clearPending) return false;
  return !!session.startupPrompt || cliOpening(session) || !!conversation && conversation.transcript.state !== 'resolved';
}

/**
 * Reads the pane once and records the launch screen showing, if any
 * (written only when that changes), and that the CLI is at its input box
 * the first time it is. A failed capture changes nothing.
 * Returns the screen, or null when none that blocks input is visible.
 */
export async function refreshStartupPrompt(session: ManagedSession, runtime: RuntimeDriver): Promise<ShownScreen | null> {
  let pane: string;
  try { pane = await multiplexer.readScreen(session.tmuxName); }
  catch {
    const recorded = session.startupPrompt;
    return recorded ? { kind: recorded.kind, id: recorded.screenId ?? '', selected: null, options: recorded.options ?? [] } : null;
  }
  // A menu no catalog lists is shown too, with its own options (ADR 0046 決策 8).
  const shown = readLaunchScreen(runtime, pane, { unlisted: true });
  const reading = isShownScreen(shown) && screenBlocksInput(shown.kind) ? shown : null;
  const recorded = session.startupPrompt;
  const unlisted = reading?.kind === 'unlisted_menu' ? { question: reading.question ?? '', options: reading.options } : null;
  if (reading && (recorded?.kind !== reading.kind || recorded.screenId !== reading.id
    || (unlisted && (recorded.question !== unlisted.question || recorded.options?.join('\n') !== unlisted.options.join('\n'))))) {
    await registry.updateSession(session.id, { startupPrompt: { kind: reading.kind, screenId: reading.id, ...unlisted, detectedAt: new Date().toISOString() } });
    // Kept, to be added to the driver's catalog (runtimes/unknown-screens.ts).
    if (unlisted) noteUnknownScreen(session, runtime, pane);
    emitLaunchScreen(session, runtime, 'startup', reading.kind, reading.id, unlisted ? pane : null);
  } else if (!reading && recorded) {
    await registry.updateSession(session.id, { startupPrompt: null });
    emitLaunchScreen(session, runtime, 'startup', null, null, null);
  }
  if (shown.kind === 'input_ready' && session.inputBoxUnseen) await registry.updateSession(session.id, { inputBoxUnseen: false });
  return reading;
}

export type { StartupAnswer };

/**
 * Gives `choice` to the runtime's launch screen of this kind in this tmux,
 * the way its catalog entry says (answerLaunchScreen). 'unsure' means
 * nothing was confirmed; the user should look at the terminal.
 */
export async function answerStartupPrompt(tmuxName: string, runtime: RuntimeDriver, kind: LaunchScreenKind, choice: string): Promise<StartupAnswer> {
  return answerLaunchScreen(
    { capture: () => multiplexer.readScreen(tmuxName), sendKey: (key) => multiplexer.sendKey(tmuxName, key) },
    runtime,
    kind,
    choice,
  );
}
