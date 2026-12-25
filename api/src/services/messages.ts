import type { TextRange } from '../contract/attachments.js';
import { pastedTextMarks } from '../records/pastedText.js';
import { readLaunchScreen } from '../runtimes/launch-screen.js';
import { recordedRuntime, recordedRuntimeId } from '../runtimes/resolve.js';
import { shellEnvironment } from '../runtimes/launch.js';
import { snapshotAccountCommand } from '../accounts/registry.js';
import { childEnv } from '../programs/child-env.js';
import { probePath } from '../programs/probe-path.js';
import { offerSend, type OutgoingSendOffer } from '../sync/sendTakers.js';
import { noteUnknownScreen } from '../runtimes/unknown-screens.js';
import { emitLaunchScreen, emitSignal, sendFacts } from '../signals/index.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import { importTurnsAfterStop } from '../sync/stopImport.js';
import { pastesText, sendRuntimeText, stopKeyFor } from '../sync/input.js';
import { confirmSubmitted } from '../sync/submitCheck.js';
import { recordSessionEvent } from '../records/session-events.js';
import { clearInputBoxBeforeTyping } from '../sync/cancelledSend.js';
import { captureAtBottom } from '../sync/paneScroll.js';
import { refreshStartupPrompt, startupPromptPossible } from '../sync/startupPrompt.js';
import { applyTurnEffects } from '../sync/turnEffects.js';
import { endIfTmuxGone } from './sessions.js';
import { nextTurn, turnStateOf } from '../sync/turnMachine.js';
import * as multiplexer from '../multiplexer/index.js';
import { deliveryRulesOf } from '../providers/delivery-rules.js';
import { type ConversationSegment, type ManagedSession, type Provider, cliOpening, findActiveConversation, inTransition } from '../records/types.js';

// Typing into a session's running CLI: the app's send and /clear
// (routes/messages.ts), and an automatic carry-on after a usage limit
// (continuity/), all go through the same checks.

export type RunningSession = ManagedSession & { provider: Provider; activeConversationId: string };

/** Why gateRunningConversation held a send back. */
export type GateCode = 'not_found' | 'session_dead' | 'no_active_conversation' | 'startup_prompt_pending' | 'interaction_pending' | 'launch_screen_unknown' | 'input_box_has_text';

export type Gate =
  | { ok: true; session: RunningSession; runtime: RuntimeDriver | undefined }
  | { ok: false; status: number; code: GateCode; message: string };

const INPUT_BOX_HAS_TEXT = 'the CLI\'s input box holds text typed in the terminal; the message was not sent';

/**
 * What anything typed into the running CLI needs first — a message, or the
 * app's /clear (typed or from its own endpoint): a tmux that still exists
 * with a bound conversation, and no prompt on screen that the CLI waits on — its
 * start-up prompt, a permission or a question. Those are the cases input is
 * held back: anything typed would be eaten by the prompt, and its Enter
 * would answer it (a permission's highlighted "Yes" approves the tool). The
 * pane is read right before sending, since the poller may not have seen a
 * prompt that just opened. Nothing goes in while a CLI is being started or
 * left: the pane may be a shell. An unrecognized screen blocks only the
 * first message into a just-started CLI (`firstMessage`, ADR 0046 決策 5),
 * and only until the user sends it anyway (`force`); after that, never
 * (see the send route's comment). Last, the CLI's input box has to be
 * empty, or what is typed would join what is there: a send the CLI took
 * back (Esc before any reply) is emptied out of it first, anything else
 * holds the input back (sync/cancelledSend.ts).
 */
export async function gateRunningConversation(
  session: ManagedSession | null | undefined,
  messages: { startupPrompt: string; interaction: string; launchScreenUnknown?: string; inputBoxHasText?: string },
  firstMessage?: { force: boolean },
): Promise<Gate> {
  if (!session) return { ok: false, status: 404, code: 'not_found', message: 'not found' };
  if (session.status === 'dead') return { ok: false, status: 409, code: 'session_dead', message: 'session is dead' };
  // The record can lag behind tmux (killed outside the app, its server gone).
  if (await endIfTmuxGone(session)) return { ok: false, status: 409, code: 'session_dead', message: 'session is dead' };
  if (!session.provider || !session.activeConversationId || inTransition(session)) {
    return { ok: false, status: 409, code: 'no_active_conversation', message: 'no active CLI conversation is bound to this tmux session' };
  }
  const activeSegment = findActiveConversation(session);
  const runtime = activeSegment ? recordedRuntime(session, activeSegment) : undefined;
  if (runtime && startupPromptPossible(session, activeSegment, runtime) && await refreshStartupPrompt(session, runtime)) {
    return { ok: false, status: 409, code: 'startup_prompt_pending', message: messages.startupPrompt };
  }
  if (session.pendingInteraction || await interactionOnScreen(session, runtime)) {
    return { ok: false, status: 409, code: 'interaction_pending', message: messages.interaction };
  }
  if (firstMessage && !firstMessage.force && isFirstInput(session) && await notAtInputBox(session, runtime)) {
    return { ok: false, status: 409, code: 'launch_screen_unknown', message: messages.launchScreenUnknown ?? messages.startupPrompt };
  }
  const box = await clearInputBoxBeforeTyping(session, runtime);
  if (!box.ok) return { ok: false, status: 409, code: 'input_box_has_text', message: messages.inputBoxHasText ?? INPUT_BOX_HAS_TEXT };
  return { ok: true, session: box.session as RunningSession, runtime };
}

/**
 * Whether what is sent now is the first this start of the CLI gets, which
 * goes only into its own input box: a conversation nothing has gone into
 * yet, or any whose CLI hasn't been seen at its box since it started (a
 * continued one, however much was said in it before).
 */
export function isFirstInput(session: ManagedSession): boolean {
  const conversation = findActiveConversation(session);
  return !!conversation && (cliOpening(session) || isUnspoken(conversation));
}

// Nothing has gone into this conversation yet: no transcript, no turn, no
// message sent from the app.
function isUnspoken(conversation: ConversationSegment): boolean {
  return conversation.transcript.state !== 'resolved' && conversation.turns.length === 0
    && !conversation.lastUserMessageAt && !conversation.unconfirmedSends?.length;
}

// The pane shows something other than the CLI's own input box (a screen it
// doesn't know, a shell). A runtime with no input-box reading, or a pane
// that can't be read, is let through: the check would only be a guess.
async function notAtInputBox(session: ManagedSession, runtime: RuntimeDriver | undefined): Promise<boolean> {
  if (!runtime?.readInputReady) return false;
  const pane = await captureAtBottom(session.tmuxName, runtime).catch(() => null);
  if (pane === null) return false;
  const screen = readLaunchScreen(runtime, pane);
  if (screen.kind === 'input_ready' || screen.kind === 'unverified') return false;
  noteUnknownScreen(session, runtime, pane);
  emitLaunchScreen(session, runtime, 'send', screen.kind, 'id' in screen ? screen.id : null, pane);
  return true;
}

async function interactionOnScreen(session: ManagedSession, runtime: RuntimeDriver | undefined): Promise<boolean> {
  if (!runtime?.readPaneInteraction) return false;
  // A question that came up while the view was scrolled back is out of
  // sight until the CLI is back at the bottom (sync/paneScroll.ts).
  const pane = await captureAtBottom(session.tmuxName, runtime).catch(() => null);
  return pane !== null && runtime.readPaneInteraction(pane) !== null;
}

/**
 * Types `text` into the CLI and records it as the app's send: the turn goes
 * to replying and the send is tracked until the transcript shows it. Only
 * after gateRunningConversation let it through.
 */
/**
 * The stop button: the runtime's interrupt key, the turn unlocked, and the
 * interrupted reply imported in the background. Only a replying /
 * awaiting_approval turn is unlocked; otherwise the key is all this does.
 */
export async function stopReply(session: RunningSession): Promise<ManagedSession | undefined> {
  const conversation = findActiveConversation(session);
  await multiplexer.sendKey(session.tmuxName, stopKeyFor(recordedRuntime(session, conversation)));
  const stopped = nextTurn(turnStateOf(session), { type: 'stop' });
  const updated = await applyTurnEffects(session, { id: session.activeConversationId }, stopped.effects);
  importTurnsAfterStop(session.id).catch((err: unknown) => console.error(`[stop] importing the interrupted turn for ${session.id} failed`, err));
  return updated;
}

export async function sendUserMessage(
  session: RunningSession,
  runtime: RuntimeDriver | undefined,
  text: string,
  pastes: readonly TextRange[] = [],
): Promise<ManagedSession | undefined> {
  await sendRuntimeText(session.tmuxName, runtime, text);
  const at = new Date().toISOString();
  const sent = nextTurn(turnStateOf(session), { type: 'send', text, at, pastes: pastedTextMarks(text, pastes) });
  const updated = await applyTurnEffects(session, { id: session.activeConversationId }, sent.effects);
  // A paste's Enter can be lost; the box is watched in the background, and
  // Enter pressed again while it holds the text (sync/submitCheck.ts). The
  // send itself returns now: the watch takes up to a few seconds.
  if (pastesText(runtime, text)) {
    void watchPastedSend(session.id, session.tmuxName, runtime, text, { conversationId: session.activeConversationId, sentAt: at });
  }
  return updated;
}

/**
 * Offers a send to the modules before anything is typed (sync/sendTakers.ts):
 * which module took it and its id for it, or null to type it as ever. Only
 * after gateRunningConversation let it through. Taken, nothing is recorded
 * on the conversation: its turn stays as it was.
 */
export function offerSendToModules(session: RunningSession, text: string): Promise<{ module: string; id: string } | null> {
  return offerSend(sendOffer(session, text));
}

function sendOffer(session: RunningSession, text: string): OutgoingSendOffer {
  const conversation = findActiveConversation(session);
  const runtime = recordedRuntime(session, conversation);
  return {
    sessionId: session.id,
    conversationId: session.activeConversationId,
    text,
    runtimeId: recordedRuntimeId(session, conversation),
    bangUnrecorded: deliveryRulesOf(runtime).bangUnrecorded,
    async environment() {
      const profile = conversation?.launchProfile ?? null;
      const account = profile ? await snapshotAccountCommand(profile) : { ok: true as const, command: null };
      if (!account.ok) return { error: 'account_unavailable' };
      const env = shellEnvironment(runtime, profile, account.command, { ...childEnv(), PATH: probePath() });
      return env ? { cwd: session.cwd, env } : { error: 'account_unavailable' };
    },
  };
}

async function watchPastedSend(
  sessionId: string,
  tmuxName: string,
  runtime: RuntimeDriver | undefined,
  text: string,
  send: { conversationId: string | null; sentAt: string },
): Promise<void> {
  try {
    const check = await confirmSubmitted(tmuxName, runtime, text);
    if (check.kind !== 'unread') {
      emitSignal(() => ({
        type: 'send', stage: check.kind === 'submitted' ? 'pane_submitted' : 'pane_held', at: new Date().toISOString(),
        sessionId, conversationId: send.conversationId, runtimeId: runtime?.runtimeId ?? null, sentAt: send.sentAt,
        ...sendFacts(text), enters: check.enters,
      }));
    }
    if (check.enters > 0 || check.kind === 'held') {
      await recordSessionEvent({
        sessionId, action: 'send_enter_repeated', result: check.kind === 'submitted' ? 'ok' : 'failed', source: 'app',
        detail: { enters: check.enters, outcome: check.kind, preview: text.slice(0, 40) },
      });
    }
  } catch (err: unknown) {
    console.error(`[send] watching the box after a paste in ${sessionId} failed`, err);
  }
}
