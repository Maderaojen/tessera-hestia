import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import * as registry from '../registry/index.js';
import { legacyStatusOf } from '../records/types.js';
import { publicTurns, sessionFor } from '../session-dto/index.js';
import { applyTurnEffects, applyUnconfirmedSends } from '../sync/turnEffects.js';
import { nextTurn, turnStateOf } from '../sync/turnMachine.js';
import * as transitions from '../services/transitions.js';
import { sendTransitionResult } from './transition-response.js';
import { recordRequestEvent, transitionOutcome } from './session-event.js';
import { dismissSend } from '../sync/delivery.js';
import { emitSignal, sendFacts } from '../signals/index.js';
import { answerSessionInteraction, answerSessionStartupPrompt, CONTROL_KEYS, respondToPane, sessionWithActiveConversation } from '../services/interaction.js';
import { gateRunningConversation, offerSendToModules, sendUserMessage, stopReply, type RunningSession } from '../services/messages.js';
import type { SendTaken } from '../contract/sessions.js';
import { forceQueuedSend, holdsSend, queueSend, withdrawQueuedSend } from '../services/queuedSend.js';
import { withCliInput } from '../sync/sessionLock.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';
import { requireRunning, requireSession } from './session-request.js';

export const messagesRouter = Router();

// pastes (capability composer_attachments): the parts of `text` that were
// pasted text, so the chat can show each as one block (records/pastedText.ts).
const sendSchema = z.object({
  text: z.string().min(1),
  // Send the first message of a just-started conversation even though its
  // pane shows no input box the app knows (launch_screen_unknown, ADR 0046).
  force: z.boolean().optional(),
  pastes: z.array(z.object({ start: z.number().int().min(0), end: z.number().int().min(0) })).max(100).optional(),
  // The client can show a send a module took instead of the CLI
  // (`sendTaken` in the answer; sync/sendTakers.ts). Absent: typed into
  // the CLI as always, whatever the modules would do.
  takeable: z.boolean().optional(),
  // Capability send_queue: one sent before
  // its CLI can take it (still starting, at a launch screen, its first
  // message) is held by the host and typed once it can (services/queuedSend.ts),
  // whatever the app does meanwhile. Absent: as before, held back with 409.
  queue: z.boolean().optional(),
});
type SendBody = z.infer<typeof sendSchema>;
const STARTUP_PROMPT_BLOCKS_SEND = 'the CLI is stopped at a start-up screen (its trust prompt, an update menu, sign-in, …); the message was not sent';
const STARTUP_PROMPT_BLOCKS_CLEAR = 'the CLI is stopped at a start-up screen; deal with it before a new conversation';
const INTERACTION_BLOCKS_SEND = 'the CLI is waiting on a confirmation or question; the message was not sent';
const LAUNCH_SCREEN_UNKNOWN = 'the CLI has not shown its input box yet; the message was not sent (send it with force to type it in anyway)';
const INTERACTION_BLOCKS_CLEAR = 'the CLI is waiting on a confirmation or question; answer it before a new conversation';

// The app's "建立新的對話": the same restart a /clear typed into the
// composer triggers (transitions.clearAndRelaunch), as its own action so
// a client needn't send a magic string. Old conversation stays listed.
messagesRouter.post('/:id/clear', async (req, res) => {
  const gate = await gateRunningConversation(await registry.getSession(req.params.id), { startupPrompt: STARTUP_PROMPT_BLOCKS_CLEAR, interaction: INTERACTION_BLOCKS_CLEAR });
  if (!gate.ok) {
    sendError(res, gate.status, gate.code, gate.message);
    return;
  }
  const result = await transitions.clearAndRelaunch(gate.session);
  await recordRequestEvent(req, gate.session.id, 'clear', transitionOutcome(result));
  sendTransitionResult(res, result);
});

// When the old CLI didn't exit in time (the poller moves the clear to
// 'awaiting_force'): reset the pane and carry on, or drop the clear and
// leave the CLI running. Same as a conversation switch's.
messagesRouter.post('/:id/clear/force', async (req, res) => {
  const result = await transitions.forceClear(req.params.id);
  await recordRequestEvent(req, req.params.id, 'clear_force', transitionOutcome(result));
  sendTransitionResult(res, result);
});

messagesRouter.post('/:id/clear/cancel', async (req, res) => {
  const result = await transitions.cancelClear(req.params.id);
  await recordRequestEvent(req, req.params.id, 'clear_cancel', transitionOutcome(result));
  sendTransitionResult(res, result);
});

// Fire-and-forget from the frontend's point of view: this returns as soon
// as the text has been typed into the pane. The reply shows up later via
// GET, once polling/index.ts finds a finalized turn in the provider's session
// log — the frontend is expected to poll that endpoint and show "等待中"
// in between.
//
// One exception, narrow and with a way past it: the first message of a
// just-started conversation goes only into the CLI's own input box, and a
// screen the app doesn't know returns launch_screen_unknown until the user
// sends it anyway (`force`; ADR 0046 決策 5). Nothing typed later is held.
//
// Deliberately no longer gated on session.status === 'ready'. It used to
// 409 otherwise, but our own "is it ready" detection is structurally
// unable to recognize some real cases (a CLI-native slash command like
// `/rc` never produces a transcript entry our parser treats as real
// conversation — see conversation notes — so a turn could get stuck
// replying forever with no way to clear it). A real terminal doesn't
// block you from typing just because it isn't sure the foreground
// process is ready to read stdin either; the worst case there (and here,
// now) is a keystroke that doesn't do anything, which is a far smaller
// problem than a permanently unusable composer. polling/index.ts's delivery-echo
// check (see its own comment) is what actually tells the user when a
// send seems to have gone nowhere, instead of preventing the send itself.
messagesRouter.post('/:id/messages', async (req, res) => {
  const parsed = parseRequest(res, sendSchema, req.body);
  if (!parsed) return;
  const { id } = req.params;
  if (parsed.text.trim() === '/clear') {
    // Typed /clear goes the app's own way (an exit the CLI verified), not into its box.
    const gate = await gateRunningConversation(await registry.getSession(id), { startupPrompt: STARTUP_PROMPT_BLOCKS_SEND, interaction: INTERACTION_BLOCKS_SEND });
    if (!gate.ok) {
      sendError(res, gate.status, gate.code, gate.message);
      return;
    }
    const result = await transitions.clearAndRelaunch(gate.session);
    await recordRequestEvent(req, id, 'clear', transitionOutcome(result), { typed: true });
    sendTransitionResult(res, result);
    return;
  }
  // A switch that began while this waited its turn at the CLI: held for the one coming up.
  if (await queuedInstead(req, res, parsed) || await withCliInput(id, () => sendNow(req, res, parsed)) === 'answered') return;
  if (!await queuedInstead(req, res, parsed)) sendError(res, 409, 'no_active_conversation', 'no active CLI conversation is bound to this tmux session');
});

/** Keeps the message with the host when its CLI can't take one yet and the app asked for that; whether it answered. */
async function queuedInstead(req: Request<{ id: string }>, res: Response, parsed: SendBody): Promise<boolean> {
  if (!parsed.queue) return false;
  const target = await registry.getSession(req.params.id);
  if (!target || !(target.queuedSend || holdsSend(target))) return false;
  const queued = await queueSend(target.id, parsed.text, parsed.pastes ?? []);
  if (queued.ok) res.status(202).json(sessionFor(req, queued.session));
  else if (queued.code === 'not_found') sendError(res, 404, 'not_found', 'not found');
  else sendError(res, 409, 'send_already_queued', 'another message waits for this CLI already');
  return true;
}

/** Checks the CLI and types the message; 'switching': nothing typed or answered, the CLI is on its way out. */
async function sendNow(req: Request<{ id: string }>, res: Response, parsed: SendBody): Promise<'answered' | 'switching'> {
  const gate = await gateRunningConversation(
    await registry.getSession(req.params.id),
    { startupPrompt: STARTUP_PROMPT_BLOCKS_SEND, interaction: INTERACTION_BLOCKS_SEND, launchScreenUnknown: LAUNCH_SCREEN_UNKNOWN },
    { force: parsed.force === true },
  );
  if (!gate.ok) {
    if (gate.code === 'no_active_conversation') return 'switching';
    sendError(res, gate.status, gate.code, gate.message);
    return 'answered';
  }
  const { session, runtime: activeRuntime } = gate;

  const text = parsed.text.trim();

  // Offered to the modules first (a `!` command the CLI wouldn't record,
  // run by the shell-commands extension): taken, nothing is typed and the
  // turn stays as it was; the answer says who took it.
  if (parsed.takeable) {
    const taken = await offerSendToModules(session, text);
    if (taken) {
      await recordRequestEvent(req, session.id, 'send_taken', 'ok', { module: taken.module, id: taken.id });
      res.status(202).json({ ...sessionFor(req, session), sendTaken: taken satisfies SendTaken });
      return 'answered';
    }
  }

  const updated = await sendUserMessage(session, activeRuntime, parsed.text, parsed.pastes);
  res.status(202).json(updated ? sessionFor(req, updated) : undefined);
  return 'answered';
}

// 取消 for a message the host still holds (capability send_queue;
// services/queuedSend.ts): nothing was typed; its words come back for the
// composer.
messagesRouter.delete('/:id/queued-send', async (req, res) => {
  const taken = await withdrawQueuedSend(req.params.id);
  if (!taken) {
    sendError(res, 409, 'no_queued_send', 'no message waits for this CLI');
    return;
  }
  res.json({ session: sessionFor(req, taken.session), text: taken.text });
});

// 仍要送出 for a message the host holds at a screen it can't read
// (deliveryState waiting `unknown_screen`): the host types it now, once,
// through the same gate — anything else on screen still holds it (its
// code, as a send's). Waits for a look already under way, never doubles it.
const FORCE_HELD: Record<string, string> = {
  no_queued_send: 'no message waits for this CLI',
  startup_prompt_pending: STARTUP_PROMPT_BLOCKS_SEND,
  interaction_pending: INTERACTION_BLOCKS_SEND,
  no_active_conversation: 'the CLI is not up yet; the message waits for it',
  pane_gone: 'the message could not be typed; it waits for the next try',
};
messagesRouter.post('/:id/queued-send/force', async (req, res) => {
  const forced = await forceQueuedSend(req.params.id);
  if (forced.ok) {
    res.json(sessionFor(req, forced.session));
    return;
  }
  if (forced.code === 'not_found') {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  sendError(res, 409, forced.code, FORCE_HELD[forced.code] ?? 'the message was not sent; it still waits');
});

// Deprecated (contract v1): a chat reads its turns from
// GET /sessions/:id/conversations/:id. Kept only for older clients; see
// "相容性與棄用" in docs/reference/api-contract-v1.md.
messagesRouter.get('/:id/messages', async (req, res) => {
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  res.json({
    // The legacy six-value status, as in the session DTO.
    status: legacyStatusOf(session),
    turns: publicTurns(session.turns),
    lastError: session.lastError,
    pendingInteraction: session.pendingInteraction,
  });
});

const respondSchema = z.union([
  z.object({ key: z.enum(CONTROL_KEYS) }),
  // submit false (contract v1 addition): typed only, no Enter; the user
  // confirms it with the Enter key once they see where it landed.
  z.object({ text: z.string().min(1), submit: z.boolean().optional() }),
]);

// A pure keystroke/text forward — nothing more. It does NOT assume sending
// a key resolves anything: pressing Right to move to the next item in an
// open menu doesn't end the interaction, so `status`/`pendingInteraction`
// are left exactly as they are. Only polling/index.ts (which keeps watching
// awaiting_approval turns, not just replying ones) decides when a pending
// interaction has actually gone away, by re-checking the transcript for a
// tool_result. Available any time the CLI is actually running (not just
// mid-interaction) — sending Esc to interrupt a normal reply is a
// legitimate thing to want to do too.
messagesRouter.post('/:id/respond', async (req, res) => {
  const parsed = parseRequest(res, respondSchema, req.body);
  if (!parsed) return;
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  if (!requireRunning(res, session, 'send to')) return;
  if (!session.activeConversationId) {
    sendError(res, 409, 'no_active_conversation', 'no active CLI conversation is bound to this tmux session');
    return;
  }

  await respondToPane(session, parsed);

  // respondToPane resets the stuck-hint clock — but does NOT clear lastError itself.
  // Same mistake as forcing status/pendingInteraction used to be: sending a
  // key doesn't confirm anything got fixed, so clearing the hint here just
  // makes the warning banner (and its buttons) vanish after one keypress
  // even though nothing is actually known to have changed. Deliberately not
  // lastUserMessageAt anymore: that one means "when the last real message
  // was sent", and a keypress bumping it made a message typed straight into
  // tmux a moment earlier look older than it, so it was never picked up as
  // new (see polling/idle-turn.ts).
  res.status(202).json(sessionFor(req, session));
});

// Answers the launch screen the CLI is stopped at (its trust prompt, an
// update menu's Skip, …) with one of the answers the session DTO lists for
// it (startupPrompt.choices), the way its catalog entry says: a menu option
// only once it is positively under the cursor, or the screen's own key.
// An unlisted menu's choices are its own labels (unlisted-menu.ts MAX_LABEL).
const startupAnswerSchema = z.object({ choice: z.string().min(1).max(120) });
messagesRouter.post('/:id/startup-prompt', async (req, res) => {
  const parsed = parseRequest(res, startupAnswerSchema, req.body, 'invalid body');
  if (!parsed) return;
  const answer = await answerSessionStartupPrompt(req.params.id, parsed.choice);
  switch (answer.kind) {
    case 'not_found':
      sendError(res, 404, 'not_found', 'not found');
      return;
    case 'unavailable':
      sendError(res, 409, 'no_startup_prompt', 'this CLI has no start-up prompt the app can answer');
      return;
    case 'unsure':
      sendError(res, 409, 'startup_prompt_unconfirmed', 'the option could not be found, so nothing was sent; answer in the terminal');
      return;
    case 'answered':
      res.json(sessionFor(req, answer.session));
  }
});

// Answers the prompt the CLI waits on — a permission or a question, as read
// from its screen (PendingInteraction.screen) — with one of its options,
// plus text for a free-text row or a note sent along with a permission (see
// sync/interaction.ts). `promptId` names the prompt the user answered: a
// different one on screen by now (the next question) is left alone.
const interactionSchema = z.object({
  promptId: z.string().min(1).max(200),
  option: z.union([z.number().int().positive(), z.literal('next')]),
  text: z.string().max(4000).optional(),
});
messagesRouter.post('/:id/interaction', async (req, res) => {
  const parsed = parseRequest(res, interactionSchema, req.body);
  if (!parsed) return;
  const answer = await answerSessionInteraction(req.params.id, parsed);
  if (answer.kind === 'not_found') {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  if (answer.kind === 'unavailable') {
    sendError(res, 409, 'no_interaction', 'the CLI has no confirmation or question the app can answer');
    return;
  }
  switch (answer.outcome) {
    case 'answered':
      res.json(sessionFor(req, answer.session));
      return;
    case 'not_shown':
      sendError(res, 409, 'no_interaction', 'the CLI is no longer waiting on this confirmation or question');
      return;
    case 'changed':
      sendError(res, 409, 'interaction_changed', 'the confirmation or question on screen has changed');
      return;
    case 'invalid':
      sendError(res, 409, 'interaction_answer_invalid', 'this option can\'t be answered that way');
      return;
    case 'unsure':
      sendError(res, 409, 'interaction_unconfirmed', 'the option or typed text could not be confirmed, so nothing was sent');
      return;
  }
});

// Stops tracking one send the CLI never showed (see sync/delivery.ts): the
// user dismissed it, or put its text back into the composer to send again.
// Only the tracking entry is dropped; nothing is sent to the pane.
const dismissSchema = z.object({ sentAt: z.string().min(1) });
messagesRouter.post('/:id/undelivered/dismiss', async (req, res) => {
  const parsed = parseRequest(res, dismissSchema, req.body, 'invalid body');
  if (!parsed) return;
  const found = await sessionWithActiveConversation(req.params.id);
  if (!found) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  const { session, conversation } = found;
  const next = dismissSend(conversation.unconfirmedSends, parsed.sentAt);
  if (!next) {
    res.json(sessionFor(req, session));
    return;
  }
  const dismissed = conversation.unconfirmedSends?.find((send) => send.at === parsed.sentAt);
  if (dismissed) {
    emitSignal(() => ({
      type: 'send', stage: 'dismissed', at: new Date().toISOString(), sessionId: session.id, conversationId: conversation.id,
      sentAt: dismissed.at, ...sendFacts(dismissed.text),
    }));
  }
  const updated = await applyUnconfirmedSends(session, conversation, next);
  res.json(sessionFor(req, updated ?? session));
});

// The composer's stop button: interrupts the in-flight reply the same way
// pressing Esc in the terminal does, then unlocks the session straight to
// an idle turn. Unlike /respond, this one does assume the key resolved
// things — an interrupted reply never gets the structural completion signal
// polling/index.ts waits for (see isTurnComplete), so leaving the turn
// replying would keep the stop button (and the "生成中…" bubble) around
// until the stuck-hint timeout instead of ending right away. The
// interrupted turn itself is imported in the background right after (see
// sync/stopImport.ts) and reaches the frontend over SSE.
messagesRouter.post('/:id/stop', async (req, res) => {
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  // No CLI running: no reply to stop — stopped already (ADR 0123), the session as it is.
  if (!session.provider || session.status === 'dead' || !session.activeConversationId) {
    res.json(sessionFor(req, session));
    return;
  }
  if (session.clearPending) {
    sendError(res, 409, 'clear_in_progress', 'CLI is restarting after /clear');
    return;
  }

  const updated = await stopReply(session as RunningSession);
  res.json(updated ? sessionFor(req, updated) : undefined);
});

// For when the user resolved something by hand directly in the terminal
// (pressed Esc themselves, answered a prompt, ...) without going through
// this API at all — we have no way to confirm that from the transcript, so
// this is a deliberate, explicit "trust me" unlock rather than something
// auto-detected. Goes straight to an idle turn (not replying): nothing was just
// sent for polling to watch for, the session is simply free to accept a new
// message again.
// Deprecated (contract v1): its name is easily confused with
// /conversations/:id/resume. Kept only for older clients; see
// docs/reference/api-contract-v1.md.
messagesRouter.post('/:id/resume', async (req, res) => {
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  // Only a replying / awaiting_approval session has anything to unlock; one free already is made already (ADR 0123).
  const resumed = nextTurn(turnStateOf(session), { type: 'manual_resume' });
  if (resumed.effects.length === 0) {
    res.json(sessionFor(req, session));
    return;
  }

  const updated = await applyTurnEffects(session, session.activeConversationId ? { id: session.activeConversationId } : null, resumed.effects);
  res.json(updated ? sessionFor(req, updated) : undefined);
});
