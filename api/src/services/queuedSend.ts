import type { TextRange } from '../contract/attachments.js';
import type { SendEvent, SendWait } from '../contract/send-stages.js';
import { withCliInput } from '../sync/sessionLock.js';
import { UNREAD_SCREEN_SETTLE_MS } from '../config.js';
import * as registry from '../registry/index.js';
import { t } from '../i18n/index.js';
import { recordSessionEvent } from '../records/session-events.js';
import { gateRunningConversation, isFirstInput, sendUserMessage, type GateCode } from './messages.js';
import { emitDeliveryState } from '../signals/index.js';
import { findActiveConversation, inTransition, isTrashed, type ManagedSession, type QueuedSend } from '../records/types.js';
import { nextSendStage, queuedDeliveryState } from '../sync/sendLifecycle.js';

export { queuedDeliveryState };

// A message the host holds until its CLI can take it (capability
// send_queue; docs/specs/message-life.md, the flow in words): sent before
// the CLI was up — a new session's first, one sent to a session whose CLI
// was just started — it is kept on the session's record and typed by the
// host itself once the CLI is at its own input box, whether or not any
// app is on screen. Its stages and every move between them are
// sync/sendLifecycle.ts's table; this only reads the session and says
// which event happened:
//   starting        its CLI isn't up yet (launching), or not bound yet
//   waiting_answer  up, but at a screen someone has to answer (its trust
//                   question, sign-in, a prompt — waiting `answer`), or one
//                   the host can't read (`unknown_screen`), or the CLI's
//                   input box holding other text (`input_box_text`): nothing typed
//                   until it is gone, or the user has it typed anyway
//                   (仍要送出, forceQueuedSend: event `forced`)
//   start_failed    the launch ended with no CLI, or the CLI (or its tmux)
//                   ended before it took it: kept, with why, until a CLI is
//                   started or continued (重試 / 換一個) and takes it back to starting
// Typed only through the same gate as any send (services/messages.ts
// gateRunningConversation: its CLI's own input box, nothing typed in it),
// and taken off the record before it is typed, so it never goes in twice.
// The poller looks at it every pass (polling/index.ts `queued send`); the send
// route as it takes it, so one sent to a ready CLI goes in at once.

/**
 * Whether a send to `session` is one to hold here: a CLI is being started
 * in it (new, continued, after a /clear, a handoff's), it is stopped at a
 * launch screen, or this is the first its CLI gets since it started, which
 * goes only into the CLI's own input box (ADR 0030).
 */
export function holdsSend(session: ManagedSession): boolean {
  if (session.status === 'dead') return false;
  if (inTransition(session)) return true;
  return !!session.provider && (!!session.startupPrompt || isFirstInput(session));
}

export type QueueResult =
  | { ok: true; session: ManagedSession }
  | { ok: false; code: 'not_found' | 'send_already_queued' };

/**
 * Takes `text` to send to session `id` once its CLI can take it, and tries
 * at once. The same words sent again while they wait are the same message
 * (a retried request); other words wait for the first to go.
 */
export async function queueSend(id: string, text: string, pastes: TextRange[], now = new Date()): Promise<QueueResult> {
  const session = await registry.getSession(id);
  if (!session) return { ok: false, code: 'not_found' };
  if (session.queuedSend) {
    return session.queuedSend.text === text ? { ok: true, session } : { ok: false, code: 'send_already_queued' };
  }
  const at = now.toISOString();
  const stage = nextSendStage(null, 'queued')!;
  const queued: QueuedSend = { text, pastes, at, stage: stage as QueuedSend['stage'], since: at, reason: null };
  await registry.updateSession(id, { queuedSend: queued });
  emitDeliveryState(session, session.activeConversationId ?? null, session.runtimeId ?? null, null, queuedDeliveryState(queued));
  await recordSessionEvent({ sessionId: id, action: 'send_queued', result: 'ok', source: 'app', detail: { chars: text.length } });
  await advanceQueuedSend(id, now);
  return { ok: true, session: (await registry.getSession(id)) ?? session };
}

/** Takes back the message waiting for session `id` (取消): its words, or null when none waits. */
export async function withdrawQueuedSend(id: string): Promise<{ session: ManagedSession; text: string } | null> {
  const session = await registry.getSession(id);
  const queued = session?.queuedSend;
  if (!session || !queued) return null;
  unreadSince.delete(id);
  const updated = await move(session, queued, 'withdrawn', new Date());
  return { session: updated ?? session, text: queued.text };
}

// One look at a time per session: the poller, the send route and 仍要送出
// may all look, and only one may type it. A look already under way makes
// the poller's and the route's go (it does what they would); 仍要送出 waits
// for it and then looks itself, since only it may pass an unknown screen.
const looking = new Map<string, Promise<unknown>>();

function look<T>(id: string, run: () => Promise<T>): Promise<T> {
  const running = run().finally(() => looking.delete(id));
  looking.set(id, running);
  return running;
}

/**
 * One look at the message waiting for session `id`: moved on by what the
 * session shows now, and typed once its CLI is at its input box.
 */
export async function advanceQueuedSend(id: string, now = new Date()): Promise<void> {
  if (looking.has(id)) return;
  await look(id, () => advance(id, now, false));
}

export type ForceResult =
  | { ok: true; session: ManagedSession }
  | { ok: false; code: 'no_queued_send' | HeldCode };

/**
 * 仍要送出 for the message waiting for session `id` at a screen the host
 * can't read (waiting `unknown_screen`): typed now all the same, once —
 * through the same gate, which still holds it for anything else on screen
 * (a prompt, its trust question, text in the CLI's box).
 */
export async function forceQueuedSend(id: string, now = new Date()): Promise<ForceResult> {
  for (let under = looking.get(id); under; under = looking.get(id)) await under.catch(() => undefined);
  const outcome = await look(id, () => advance(id, now, true));
  if (outcome.kind === 'none') return { ok: false, code: 'no_queued_send' };
  if (outcome.kind === 'held') return { ok: false, code: outcome.code };
  const session = await registry.getSession(id);
  return session ? { ok: true, session } : { ok: false, code: 'not_found' };
}

// What a look did: typed it, left it waiting (why: the gate's, or its typing failed), or found none to type.
type HeldCode = GateCode | 'pane_gone';
type Look = { kind: 'typed' } | { kind: 'held'; code: HeldCode } | { kind: 'none' };
const NOT_UP: Look = { kind: 'held', code: 'no_active_conversation' };

async function advance(id: string, now: Date, force: boolean): Promise<Look> {
  const session = await registry.getSession(id);
  const queued = session?.queuedSend;
  if (!session || !queued) return { kind: 'none' };
  if (session.status === 'dead') {
    // Closed or deleted in the app: it goes with it. Its tmux gone any other
    // way isn't the user's doing: kept, saying so.
    if (session.endedBy === 'app' || isTrashed(session)) {
      await move(session, queued, 'withdrawn', now);
      return { kind: 'none' };
    }
    if (queued.stage !== 'start_failed') await move(session, queued, 'launch_failed', now, { reason: t('session.sync.quitBeforeTaking'), conversationId: session.activeConversationId ?? null });
    return NOT_UP;
  }
  if (queued.stage === 'start_failed') {
    if (inTransition(session)) await move(session, queued, 'relaunched', now);
    return NOT_UP;
  }
  if (inTransition(session)) {
    if (queued.stage === 'waiting_answer') await move(session, queued, 'screen_gone', now);
    return NOT_UP;
  }
  const conversation = findActiveConversation(session);
  if (!session.provider || !conversation) {
    // The launch ended with no CLI: failed (with why), or cancelled — then it goes.
    if (session.lastError) {
      await move(session, queued, 'launch_failed', now, { reason: session.lastError });
      return NOT_UP;
    }
    await move(session, queued, 'withdrawn', now);
    return { kind: 'none' };
  }
  return withCliInput(id, () => typeQueued(id, queued, force, now));
}

// Typed if its CLI takes it now. The session is read again: a switch may have begun while this waited its turn.
async function typeQueued(id: string, queued: QueuedSend, force: boolean, now: Date): Promise<Look> {
  const session = await registry.getSession(id);
  if (!session?.queuedSend || session.queuedSend.at !== queued.at) return { kind: 'none' };
  const gate = await gateRunningConversation(session, GATE_WORDS, isFirstInput(session) ? { force } : undefined);
  const unread = !gate.ok && gate.code === 'launch_screen_unknown';
  if (!unread) unreadSince.delete(id);
  if (!gate.ok) {
    // Its record says why next time (above).
    if (gate.code === 'not_found') return { kind: 'none' };
    if (gate.code === 'session_dead') return { kind: 'held', code: gate.code };
    if (gate.code === 'no_active_conversation') {
      if (queued.stage === 'waiting_answer') await move(session, queued, 'screen_gone', now);
    } else if (!unread || queued.stage !== 'starting' || staysUnread(id, now)) {
      const waiting = waitOf(gate.code);
      if (queued.stage !== 'waiting_answer' || (queued.waiting ?? 'answer') !== waiting) await move(session, queued, 'screen_shown', now, { waiting });
    }
    return { kind: 'held', code: gate.code };
  }
  // Off the record first: whatever happens to the typing, never twice.
  const taken = await registry.updateSession(id, { queuedSend: null });
  if (!taken) return { kind: 'none' };
  const event = force && queued.stage === 'waiting_answer' && queued.waiting === 'unknown_screen' ? 'forced' : 'typed';
  await recordSessionEvent({ sessionId: id, action: 'send_queued', result: event, source: 'app', detail: { waitedMs: now.getTime() - Date.parse(queued.at) } });
  // From here on it is any send (sync/delivery.ts tracks it: awaiting, …).
  try {
    await sendUserMessage(gate.session, gate.runtime, queued.text, queued.pastes);
    return { kind: 'typed' };
  } catch (err) {
    // The typing failed (tmux gone, a key not taken): back on the record as
    // it was, for the next look. Never typed twice all the same: whatever
    // went into the CLI's box shows there, and the gate types nothing into a box with text.
    await registry.updateSession(id, { queuedSend: queued });
    await recordSessionEvent({ sessionId: id, action: 'send_queued', result: 'type_failed', source: 'app', detail: { error: err instanceof Error ? err.message : String(err) } });
    return { kind: 'held', code: 'pane_gone' };
  }
}

// Since when each session's screen could not be read, while its message
// waits: a CLI only just started is still drawing its first one. Kept in
// memory: after a restart it is waited on once more.
const unreadSince = new Map<string, number>();

function staysUnread(id: string, now: Date): boolean {
  const since = unreadSince.get(id) ?? now.getTime();
  unreadSince.set(id, since);
  return now.getTime() - since >= UNREAD_SCREEN_SETTLE_MS;
}

// What a message the gate held waits on (SEND_WAITS).
function waitOf(code: GateCode): SendWait {
  if (code === 'launch_screen_unknown') return 'unknown_screen';
  if (code === 'input_box_has_text') return 'input_box_text';
  return 'answer';
}

// Never shown: the poller only reads the gate's codes.
const GATE_WORDS = { startupPrompt: 'startup prompt', interaction: 'interaction', launchScreenUnknown: 'launch screen', inputBoxHasText: 'input box' };

async function move(session: ManagedSession, queued: QueuedSend, event: SendEvent, now: Date, why: { reason?: string; waiting?: SendWait; conversationId?: string | null } = {}): Promise<ManagedSession | undefined> {
  const to = nextSendStage(queued.stage, event);
  if (to === undefined) return session;
  const reason = why.reason ?? null;
  const next: QueuedSend | null = to === null
    ? null
    : {
      ...queued, stage: to as QueuedSend['stage'], since: to === queued.stage ? queued.since : now.toISOString(),
      reason: to === 'start_failed' ? reason : null, waiting: to === 'waiting_answer' ? why.waiting ?? 'answer' : null,
      conversationId: to === 'start_failed' ? why.conversationId ?? null : null,
    };
  const updated = await registry.updateSession(session.id, { queuedSend: next });
  emitDeliveryState(session, session.activeConversationId ?? null, session.runtimeId ?? null, queuedDeliveryState(queued), queuedDeliveryState(next));
  if (to === null || to === 'start_failed') {
    await recordSessionEvent({ sessionId: session.id, action: 'send_queued', result: event, source: 'app', detail: reason ? { reason } : {} });
  }
  return updated;
}
