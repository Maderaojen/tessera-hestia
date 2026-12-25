import type { RuntimeDriver } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';
import { sendRuntimeText } from './input.js';
import { captureAtBottom, returnToBottom } from './paneScroll.js';
import { isReplying, type ManagedSession, type TurnPhase } from '../records/types.js';
import { clearInputBoxBeforeTyping } from './cancelledSend.js';
import { clearInputBox, readInputBox, readsInputBox } from './inputBox.js';

// Time for the CLI to settle at its prompt after an interrupt.
const INTERRUPT_SETTLE_MS = 500;

/**
 * Whether this runtime can be asked to exit right now. Mid-reply, an exit
 * would be queued as a prompt or only interrupt the turn, so a runtime
 * without a verified interrupt cannot be exited safely until the reply ends.
 */
export function canRequestExit(runtime: RuntimeDriver, phase: TurnPhase | null): boolean {
  if (runtime.buildExitPlan().status !== 'supported') return false;
  return !isReplying(phase) || !!runtime.interruptReply;
}

/**
 * Asks the running CLI to exit through its runtime's verified exit, first
 * interrupting an in-flight reply with the runtime's verified interrupt key.
 * Sends each key at most once; throws if delivery could not be confirmed.
 *
 * A typed exit goes into an empty input box only: Claude Code puts a send
 * back there when it is interrupted before it began, and the exit typed
 * after it went in as part of the message — the CLI stayed, and the switch
 * waited for it (2026-12-25). With `session`, a send of the app's found
 * there is settled as taken back, its words kept for the user.
 */
export async function requestRuntimeExit(tmuxName: string, runtime: RuntimeDriver, phase: TurnPhase | null, session: ManagedSession | null = null): Promise<void> {
  const plan = runtime.buildExitPlan();
  if (plan.status !== 'supported' || !canRequestExit(runtime, phase)) throw new Error('runtime exit is not verified for this state');
  // Its question about background work comes up in place of the input box,
  // out of sight while the view is scrolled back (leftExitQuestion).
  await returnToBottom(tmuxName, runtime);
  if (isReplying(phase) && runtime.interruptReply) {
    await multiplexer.sendKey(tmuxName, runtime.interruptReply);
    await new Promise((resolve) => setTimeout(resolve, INTERRUPT_SETTLE_MS));
  }
  if (plan.kind === 'text') {
    await emptyInputBox(tmuxName, runtime, session);
    await sendRuntimeText(tmuxName, runtime, plan.text);
  }
  else await multiplexer.sendKey(tmuxName, plan.key);
}

async function emptyInputBox(tmuxName: string, runtime: RuntimeDriver, session: ManagedSession | null): Promise<void> {
  if (!readsInputBox(runtime)) return;
  if (session) await clearInputBoxBeforeTyping(session, runtime).catch(() => undefined);
  // Anything else typed there would go with the CLI in any case.
  const left = await readInputBox(tmuxName, runtime);
  if (left && !await clearInputBox(tmuxName, runtime, left)) throw new Error('the input box could not be emptied before the exit');
}

/**
 * When the CLI answered an exit with its question about background work
 * (RuntimeDriver.exitConfirm: Claude Code's "Background work is running"),
 * leaves it with the CLI's cancel key and returns true: no flow that asks a
 * CLI to exit leaves the pane on that question. Whether to stop the work
 * (closing or resetting by force) is the user's to say.
 */
export async function leftExitQuestion(tmuxName: string, runtime: Pick<RuntimeDriver, 'exitConfirm' | 'paneScroll'>): Promise<boolean> {
  if (!runtime.exitConfirm) return false;
  let screen: string;
  try { screen = await captureAtBottom(tmuxName, runtime); } catch { return false; }
  if (!runtime.exitConfirm.read(screen)) return false;
  try { await multiplexer.sendKey(tmuxName, runtime.exitConfirm.cancelKey); } catch { /* the question stays; the user sees it in the terminal */ }
  return true;
}
