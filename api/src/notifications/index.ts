import path from 'node:path';
import { isAutomatedMessage } from '../contract/automatedMessages.js';
import { sessionLink } from '../contract/links.js';
import * as push from '../push/index.js';
import { getRuntimeDriver, isRuntimeId } from '../runtimes/index.js';
import * as sessionStream from '../streams/session-stream.js';
import { activeTurnPhase, deriveSessionActivity, type ManagedSession } from '../records/types.js';
import { t } from '../i18n/index.js';
import { FINISHED_PUSH_DELAY_MS } from '../config.js';

// What's worth a notification when the app isn't in front of you: a reply
// that finished, and a CLI waiting for you to confirm something. Read off
// the session updates every change already publishes (the stored records,
// read with the same rules the session DTO uses: activeTurnPhase,
// deriveSessionActivity); the first update seen for a session only sets its
// baseline.
//
// A reply counts as finished only when the CLI's hook ended the turn
// ('hook', cli-events/) or the transcript did ('transcript', or
// 'quiescence' for a CLI whose transcript can't say): not the pane safety net ending one the transcript still has
// open (most of those are taken up again seconds later), nor the user's
// own stop. Even then it waits FINISHED_PUSH_DELAY_MS, and is dropped if
// the session gets back to work first.

//
// One message of the person's, one 「做完了」 (ADR 0125; ticket Q-T1362,
// 使用者：「通知太頻繁」): a turn Hestia started by typing its own message
// (contract automatedMessages.ts: a ticket's notice, a delegation's or a
// handoff's) tells nothing of its own; it ends the chain the person's last
// message began, so if that one wasn't told yet (Hestia's message came
// before its FINISHED_PUSH_DELAY_MS was up), it is told now, once. The CLI
// going on by itself after that tells nothing more. A delegate's session
// works on the delegation's messages, so it never says it finished or
// looks stuck unless the person typed there; the delegation's own pushes
// speak for it. Every confirmation is still asked for; the ones after the
// first in the same turn replace it without a sound (`quiet`).

// stalledTold: this turn's stuck hint has been notified already; a turn
// that keeps going quiet is told once.
// personAt: when the person's last message was sent (lastUserMessageAt of
// one they typed, in the app or the terminal); toldFor: the one whose
// finished was told; askedFor: the turn (its lastUserMessageAt) a
// confirmation was last asked for in.
type Seen = {
  phase: ReturnType<typeof activeTurnPhase>;
  activity: ReturnType<typeof deriveSessionActivity>;
  stalledTold?: boolean;
  personAt?: string | null;
  toldFor?: string | null;
  askedFor?: string | null;
};
const seen = new Map<string, Seen>();

export function titleOf(session: Pick<ManagedSession, 'alias' | 'cwd'>): string {
  return session.alias ?? (path.basename(session.cwd) || session.cwd);
}

export function seenOf(session: ManagedSession): Seen {
  return { phase: activeTurnPhase(session), activity: deriveSessionActivity(session) };
}

// Whether the last message sent into the session was the person's: not one
// Hestia typed. One whose text isn't known counts as theirs.
function sentByPerson(session: ManagedSession): boolean {
  return !session.lastUserMessageText || !isAutomatedMessage(session.lastUserMessageText);
}

// The person's last message, as of this update: this one's when it is
// theirs, else the one seen before.
function personAtOf(previous: Seen | undefined, session: ManagedSession): string | null {
  return session.lastUserMessageAt && sentByPerson(session) ? session.lastUserMessageAt : previous?.personAt ?? null;
}

/**
 * A notification to send: what it shows, and what it's about (push/index.ts
 * Notice). `forMessage`: a finished one's, the person's message it tells
 * the end of (null: not known — told every time, as before).
 */
export type Outgoing = { message: push.PushMessage; notice: push.Notice; forMessage?: string | null };

// How long the turn that just ended took, from the message that opened it
// (sent from the app or typed in the terminal); null when that's unknown.
function turnMsOf(session: ManagedSession, now: number): number | null {
  const startedAt = Date.parse(session.lastUserMessageAt ?? '');
  return Number.isNaN(startedAt) ? null : Math.max(0, now - startedAt);
}

// The longest line a notice says about the prompt it answers.
const DETAIL_MAX = 300;

/**
 * What a "waiting for you" notification can answer from the notification
 * itself (contract/push.ts NOTICE_ACTIONS), read off the prompt on the
 * CLI's screen the way the app's own buttons are (useInteractionPrompt.ts):
 * a permission's first option allows, its last ("No, and tell …") denies,
 * and takes the reply as its note when it can carry one; a single question
 * with a row to type into takes the reply as its answer. Nothing for a
 * prompt the API can't read. `detail`: what it is about (the title and the
 * command), for the phone to show before anyone taps.
 */
export function promptAnswering(session: ManagedSession): { answering: push.NoticeAnswering; detail?: string } | null {
  const pending = session.pendingInteraction;
  const screen = pending?.screen;
  if (!pending || !screen) return null;
  const actions: push.NoticeAnswering['actions'] = [];
  if (screen.kind === 'permission' && screen.options.length > 1) {
    const last = screen.options.at(-1)!;
    actions.push('allow', 'deny');
    if (last.amendable) actions.push('reply');
  } else if (screen.kind === 'question' && !screen.multiSelect && !screen.steps && screen.options.some((option) => option.freeText)) {
    actions.push('reply');
  }
  if (actions.length === 0) return null;
  const detail = [screen.title, screen.detail].filter((line): line is string => !!line && line.trim() !== '').join('\n').trim();
  return {
    answering: { sessionId: session.id, promptId: pending.toolUseId, actions },
    ...(detail ? { detail: detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail } : {}),
  };
}

export function notificationFor(previous: Seen | undefined, session: ManagedSession, now = Date.now()): Outgoing | null {
  if (!previous) return null;
  const { phase, activity } = seenOf(session);
  const runtime = isRuntimeId(session.runtimeId) ? getRuntimeDriver(session.runtimeId) : undefined;
  const cli = runtime?.label ?? session.provider ?? 'CLI';
  const base = { title: titleOf(session), url: sessionLink(session.id) };
  const about = (event: push.PushEvent) => ({ event, sessionId: session.id });
  // A delegate's session on the delegation's own messages: the delegation speaks for it.
  const delegationsOwn = !!session.delegationOrigin && !sentByPerson(session);
  if (activity === 'awaiting_approval' && previous.activity !== 'awaiting_approval') {
    const answerable = promptAnswering(session);
    const quiet = previous.askedFor !== undefined && previous.askedFor === (session.lastUserMessageAt ?? null);
    return {
      message: { ...base, body: t('push.session.awaitingApproval', { cli }), tag: `${session.id}:approval` },
      notice: { ...about('session.approval'), ...(answerable ?? {}), ...(quiet ? { quiet: true } : {}) },
    };
  }
  if (activity === 'stalled' && previous.activity !== 'stalled' && !previous.stalledTold && !delegationsOwn) {
    return { message: { ...base, body: t('push.session.stalled', { cli }), tag: `${session.id}:stalled` }, notice: about('session.stalled') };
  }
  const finished = previous.phase === 'replying' && phase === 'idle'
    && activity !== 'ended' && activity !== 'starting'
    && (session.turnEndedBy === 'hook' || session.turnEndedBy === 'transcript' || session.turnEndedBy === 'quiescence');
  if (finished) {
    // Not known whose turn it was (no message recorded): told, as before.
    const forMessage = session.lastUserMessageAt ? personAtOf(previous, session) : null;
    if (session.lastUserMessageAt && (!forMessage || forMessage === previous.toldFor)) return null;
    const startedAt = forMessage ? Date.parse(forMessage) : Number.NaN;
    return {
      message: { ...base, body: t('push.session.replied', { cli }), tag: `${session.id}:reply` },
      // A reply from the notification is the next message.
      notice: {
        ...about('session.finished'),
        turnMs: Number.isNaN(startedAt) ? turnMsOf(session, now) : Math.max(0, now - startedAt),
        answering: { sessionId: session.id, promptId: null, actions: ['reply'] },
      },
      forMessage,
    };
  }
  return null;
}

export function startNotifications(
  send: (message: push.PushMessage, notice: push.Notice) => Promise<void> = push.sendToAll,
): () => void {
  // Finished notices waiting out FINISHED_PUSH_DELAY_MS, by session.
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const cancel = (sessionId: string) => {
    clearTimeout(pending.get(sessionId));
    pending.delete(sessionId);
  };
  const deliver = ({ message, notice }: Outgoing) => {
    void send(message, notice).catch((err) => console.warn('[push] failed', err));
  };
  const unobserve = sessionStream.observeAll((sessionId, event) => {
    if (event.type === 'deleted') {
      seen.delete(sessionId);
      cancel(sessionId);
      return;
    }
    const { session } = event;
    const previous = seen.get(sessionId);
    const outgoing = notificationFor(previous, session);
    const now = seenOf(session);
    const stalledTold = now.phase === 'replying' || now.phase === 'awaiting_approval'
      ? !!previous?.stalledTold || outgoing?.notice.event === 'session.stalled'
      : false;
    const personAt = personAtOf(previous, session);
    seen.set(sessionId, {
      ...now,
      stalledTold,
      personAt,
      // First seen at rest: what the person last sent was done before this was watching.
      toldFor: previous ? previous.toldFor ?? null : now.phase === 'idle' ? personAt : null,
      askedFor: outgoing?.notice.event === 'session.approval' ? session.lastUserMessageAt ?? null : previous?.askedFor,
    });
    // Back at work (or gone): the reply wasn't the end after all.
    if (now.phase !== 'idle') cancel(sessionId);
    if (!outgoing) return;
    if (outgoing.notice.event === 'session.finished') {
      cancel(sessionId);
      pending.set(sessionId, setTimeout(() => {
        pending.delete(sessionId);
        const current = seen.get(sessionId);
        if (current && outgoing.forMessage) seen.set(sessionId, { ...current, toldFor: outgoing.forMessage });
        deliver(outgoing);
      }, FINISHED_PUSH_DELAY_MS));
    } else {
      deliver(outgoing);
    }
  });
  return () => {
    unobserve();
    for (const sessionId of [...pending.keys()]) cancel(sessionId);
  };
}
