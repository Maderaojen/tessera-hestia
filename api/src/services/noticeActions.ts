import * as registry from '../registry/index.js';
import { claimAnswer, noticeAnswering, type NoticeAnswering } from '../push/notices.js';
import { answerSessionInteraction, type InteractionAnswer } from './interaction.js';
import { gateRunningConversation, sendUserMessage } from './messages.js';
import type { NoticeAction, PushNotice } from '../contract/push.js';
import type { InteractionOption, InteractionScreen } from '../contract/sessions.js';
import type { ManagedSession } from '../records/types.js';

// Answering a notice from the notification itself (contract/push.ts
// NOTICE_ACTIONS; docs/specs/native-push.md §7): allow, deny or a one-line
// reply, sent by the app's native code with its action key, or by the app
// with its login. Nothing of its own: a confirmation is answered by
// answerSessionInteraction, the same as the chat's buttons
// (POST /sessions/:id/interaction), and a reply after a finished turn is
// sent by sendUserMessage behind gateRunningConversation, the same as the
// composer (POST /sessions/:id/messages). Each notice is answered once
// (push/notices.ts claimAnswer), and only while the CLI still waits on
// what it was about.

/**
 * done: answered. not_found: the notice lapsed. unavailable: the notice
 * doesn't take that action. resolved: the CLI no longer waits on it.
 * answered: another tap answered it already. unconfirmed: the answer
 * couldn't be confirmed on the CLI's screen, or the CLI isn't ready for a
 * message now; nothing was confirmed.
 */
export type NoticeActionOutcome = 'done' | 'not_found' | 'unavailable' | 'resolved' | 'answered' | 'unconfirmed';

export type NoticeActionRequest = { action: NoticeAction; text?: string; requestId: string };

export type NoticeActionDeps = {
  getSession(id: string): Promise<ManagedSession | null | undefined>;
  answerInteraction: typeof answerSessionInteraction;
  gate: typeof gateRunningConversation;
  send: typeof sendUserMessage;
};

const defaultDeps: NoticeActionDeps = {
  getSession: (id) => registry.getSession(id),
  answerInteraction: answerSessionInteraction,
  gate: gateRunningConversation,
  send: sendUserMessage,
};

/** The option an action picks on a prompt's screen (notifications/index.ts promptAnswering says which are offered). */
export function optionFor(screen: InteractionScreen, action: NoticeAction): InteractionOption | null {
  if (screen.kind === 'permission') {
    if (screen.options.length < 2) return null;
    if (action === 'allow') return screen.options[0]!;
    const last = screen.options.at(-1)!;
    if (action === 'deny') return last;
    return last.amendable ? last : null;
  }
  if (screen.kind === 'question' && action === 'reply' && !screen.multiSelect) return screen.options.find((option) => option.freeText) ?? null;
  return null;
}

function interactionOutcome(answer: InteractionAnswer): NoticeActionOutcome {
  if (answer.kind !== 'done') return 'resolved'; // gone, or being answered elsewhere right now
  switch (answer.outcome) {
    case 'answered': return 'done';
    case 'not_shown':
    case 'changed': return 'resolved';
    case 'invalid': return 'unavailable';
    case 'unsure': return 'unconfirmed';
  }
}

async function answerPrompt(answering: NoticeAnswering & { promptId: string }, request: NoticeActionRequest, deps: NoticeActionDeps): Promise<NoticeActionOutcome> {
  const session = await deps.getSession(answering.sessionId);
  const pending = session?.pendingInteraction;
  // Another prompt now, or none: what the notification asked is settled.
  if (!pending?.screen || pending.toolUseId !== answering.promptId) return 'resolved';
  const option = optionFor(pending.screen, request.action);
  if (!option) return 'unavailable';
  const text = request.action === 'reply' ? request.text : undefined;
  return interactionOutcome(await deps.answerInteraction(answering.sessionId, { promptId: answering.promptId, option: option.number ?? 'next', ...(text ? { text } : {}) }));
}

// The prompts gateRunningConversation stops a message at, in its own words (logs only).
const GATE_MESSAGES = {
  startupPrompt: 'the CLI is stopped at a start-up screen; the reply was not sent',
  interaction: 'the CLI is waiting on a confirmation or question; the reply was not sent',
  launchScreenUnknown: 'the CLI has not shown its input box yet; the reply was not sent',
};

async function sendReply(notice: PushNotice, answering: NoticeAnswering, text: string, deps: NoticeActionDeps): Promise<NoticeActionOutcome> {
  const session = await deps.getSession(answering.sessionId);
  if (!session) return 'resolved';
  // A message sent since (from the app, or typed in the terminal): the turn the notification was about has moved on.
  const since = Date.parse(session.lastUserMessageAt ?? '');
  if (!Number.isNaN(since) && since > Date.parse(notice.createdAt)) return 'resolved';
  const gate = await deps.gate(session, GATE_MESSAGES, { force: false });
  if (!gate.ok) return gate.code === 'not_found' || gate.code === 'session_dead' || gate.code === 'no_active_conversation' ? 'resolved' : 'unconfirmed';
  await deps.send(gate.session, gate.runtime, text);
  return 'done';
}

/** Answers notice `id` (contract/push.ts PushNoticeActionRequest); the route has checked who may. */
export async function answerNotice(id: string, request: NoticeActionRequest, deps: NoticeActionDeps = defaultDeps): Promise<NoticeActionOutcome> {
  const found = noticeAnswering(id);
  if (!found) return 'not_found';
  const { notice, answering } = found;
  if (!answering || !answering.actions.includes(request.action)) return 'unavailable';
  const text = request.text?.replace(/\s+/g, ' ').trim() ?? '';
  if (request.action === 'reply' && !text) return 'unavailable';
  const result = await claimAnswer(
    id,
    request.requestId,
    () => (answering.promptId !== null
      ? answerPrompt({ ...answering, promptId: answering.promptId }, { ...request, text }, deps)
      : request.action === 'reply' ? sendReply(notice, answering, text, deps) : Promise.resolve<NoticeActionOutcome>('unavailable')),
    // Only an answer that reached the CLI holds the notice; one that sent nothing leaves it for another try.
    (outcome) => outcome === 'done' || outcome === 'unconfirmed',
  );
  if (result === 'lapsed') return 'not_found';
  return result;
}
