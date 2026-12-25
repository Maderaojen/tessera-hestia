import { MISSING_GIVE_UP_MS, OWN_SEND_SLACK_MS } from '../../contract/send-stages.js';
import type { PermissionMode } from '../../contract/permissions.js';
import { randomUUID } from 'node:crypto';
import { handoffStartedDetail, hasIncomingNotes, type BriefNoteCode, type ContinuityDefaults, type ContinuityHandoff, type ContinuityEventKind, type HandoffConfirm, type HandoffSource, type HandoffTrigger } from '../../contract/continuity.js';
import { prompt, t, type PromptKey } from '../../i18n/index.js';
import { HANDOFF_PROMPTS } from './policy.js';
import type { ContinuityPorts, ContinuityPushEvent, SessionView } from './ports.js';
import type { ModuleHandoffRecord } from '../../module-host/types.js';
import { newLaunchGuard, type LaunchGuard } from '../../contract/launch-guard.js';

// One handoff, step by step:
//   writing_brief  the CLI being left writes its brief (or can't)
//   switching      same tmux, new conversation on the target profile
//   briefing       the new CLI is told to read the brief — typed only into
//                  its input box, in once its transcript shows it, and
//                  (confirm 'auto') watched through its first turn
//   reporting      it reads it and reports what it understood
//   awaiting_confirmation  the user decides
// A CLI taking over that quits before it took over fails the handoff (it
// is not done); one that quit to finish updating itself is started again
// once, same profile, same tmux (ADR 0030, launch-guard/decide.ts).
// Each call to advanceHandoff moves at most one step and only from what it
// observes now, so a restart (or a slow CLI) just picks up where it was.
//
// Whatever the CLI being left manages, the brief always ends with the app's
// own part — where things stand, how to pick up, and the whole recorded
// conversation beside it — so the CLI taking over can find its own way in.
//
// With source 'incoming' nothing is asked of the CLI being left: the app
// writes its part as soon as the turn under way has ended (or was
// interrupted, as the user chose), and the CLI taking over is asked to read
// the conversation and add its own notes to the brief before it reports.

// How long a turn in progress is waited out before it is interrupted, and
// how long after an interrupt before anything is typed: the CLI needs a
// moment to settle back at its input box.
export const TURN_WAIT_MS = 10 * 60_000;
export const SETTLE_AFTER_INTERRUPT_MS = 3_000;
// How long the app's own messages wait out a prompt on screen, and the
// relaunch gets to show up, before the handoff is given up.
export const BLOCKED_GIVE_UP_MS = 10 * 60_000;
export const SWITCH_GIVE_UP_MS = 5 * 60_000;
// The CLI asked to write the brief finished its turn without writing it.
const IDLE_WITHOUT_BRIEF_MS = 90_000;

// Why the app wrote the brief itself: a code the app words in its own
// language, and the words that go into the brief and the handoff's record
// (i18n/prompts, Chinese: the LLM taking over reads them).
type BriefNote = { code: BriefNoteCode; text: string };
const BRIEF_NOTES: Record<BriefNoteCode, PromptKey> = {
  limit_hit: 'continuity.handoff.note.limitHit',
  mechanical_only: 'continuity.handoff.note.mechanicalOnly',
  user_skipped: 'continuity.handoff.note.userSkipped',
  cli_gone: 'continuity.handoff.note.cliGone',
  never_settled: 'continuity.handoff.note.neverSettled',
  send_failed: 'continuity.handoff.note.sendFailed',
  waiting_elsewhere: 'continuity.handoff.note.waitingElsewhere',
  cut_short: 'continuity.handoff.note.cutShort',
  never_arrived: 'continuity.handoff.note.neverArrived',
  limit_while_writing: 'continuity.handoff.note.limitWhileWriting',
  timed_out: 'continuity.handoff.note.timedOut',
  no_brief_written: 'continuity.handoff.note.noBriefWritten',
};
const briefNote = (code: BriefNoteCode, values?: Record<string, unknown>): BriefNote => ({ code, text: prompt(BRIEF_NOTES[code], values) });

export type HandoffContext = {
  ports: ContinuityPorts;
  policy: ContinuityDefaults;
  now: Date;
  // A handoff's events carry its id.
  record(kind: ContinuityEventKind, detail: string | null, handoffId?: string): void;
  notify(body: string, event: ContinuityPushEvent): void;
};

export type HandoffOutcome =
  | { kind: 'continue'; handoff: ContinuityHandoff }
  | { kind: 'done' }
  // `tail`: the pane's last lines, when they say something. `bare`: the
  // CLI taking over never took over and the tmux has no CLI now, so
  // another profile can be started in it.
  | { kind: 'failed'; reason: string; tail?: string | null; bare?: boolean };

export async function beginHandoff(
  ctx: HandoffContext,
  sessionId: string,
  input: {
    trigger: HandoffTrigger; view: SessionView & { conversationId: string }; toProfileId: string; toLabel: string; interrupt?: boolean;
    // This handoff's own choices; absent: the policy's.
    source?: HandoffSource; confirm?: HandoffConfirm;
    // The user's own choice for the CLI taking over; absent: the setting then.
    permissionMode?: PermissionMode;
  },
): Promise<ContinuityHandoff> {
  const id = randomUUID();
  const brief = await ctx.ports.prepareBrief(sessionId, id);
  const now = ctx.now.toISOString();
  ctx.record('handoff_started', handoffStartedDetail(input.trigger, input.toLabel), id);
  const handoff: ContinuityHandoff = {
    id,
    trigger: input.trigger,
    fromConversationId: input.view.conversationId,
    toConversationId: null,
    fromProfileId: input.view.profileId,
    toProfileId: input.toProfileId,
    toLabel: input.toLabel,
    source: input.source ?? ctx.policy.handoffSource,
    confirm: input.confirm ?? ctx.policy.handoffConfirm,
    ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
    stage: 'writing_brief',
    briefFile: brief.file,
    briefPath: brief.absolute,
    briefSource: null,
    briefNote: null,
    briefNoteCode: null,
    interrupt: input.trigger === 'hard' || !!input.interrupt,
    interruptedAt: null,
    startedAt: now,
    stageSince: now,
    sentAt: null,
    resent: 0,
  };
  // A reply under way is waited out first (writingBrief): the app's part is
  // then of the conversation as it is left.
  const waits = isReplyUnderWay(input.view) && !handoff.interrupt && input.trigger !== 'limit_hit';
  return waits || asksForBrief(ctx, handoff) ? handoff : appsBrief(ctx, sessionId, handoff);
}

/** Whether the CLI being left is asked to write the brief. One that hit its limit can't answer. */
function asksForBrief(ctx: HandoffContext, handoff: ContinuityHandoff): boolean {
  return handoffSourceOf(ctx, handoff) === 'self_then_mechanical' && handoff.trigger !== 'limit_hit';
}

/** The brief when nothing of it is asked of the CLI being left. */
function appsBrief(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff): Promise<ContinuityHandoff> {
  // The CLI taking over adds its own notes.
  if (handoffSourceOf(ctx, handoff) === 'incoming') return assembleBrief(ctx, sessionId, handoff, null, null, { incoming: true });
  return assembleBrief(ctx, sessionId, handoff, null, briefNote(handoff.trigger === 'limit_hit' ? 'limit_hit' : 'mechanical_only'));
}

const isReplyUnderWay = (view: SessionView): boolean => view.phase !== null && view.phase !== 'idle';

/** This handoff's own choices; one saved before it had them follows the policy. */
export function handoffSourceOf(ctx: Pick<HandoffContext, 'policy'>, handoff: ContinuityHandoff): HandoffSource {
  return handoff.source ?? ctx.policy.handoffSource;
}
export function handoffConfirmOf(ctx: Pick<HandoffContext, 'policy'>, handoff: ContinuityHandoff): HandoffConfirm {
  return handoff.confirm ?? ctx.policy.handoffConfirm;
}

function enter(ctx: HandoffContext, handoff: ContinuityHandoff, stage: ContinuityHandoff['stage']): ContinuityHandoff {
  return { ...handoff, stage, stageSince: ctx.now.toISOString(), sentAt: null, resent: 0 };
}

function since(ctx: HandoffContext, iso: string | null): number {
  return iso ? ctx.now.getTime() - Date.parse(iso) : 0;
}

/** The brief as handed over: what the CLI being left wrote (if anything), then the app's own part. */
async function assembleBrief(
  ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff, selfText: string | null, note: BriefNote | null,
  options: { incoming?: boolean } = {},
): Promise<ContinuityHandoff> {
  const written = selfText?.trim() ? selfText.trim() : null;
  const briefSource = written ? 'self' : options.incoming ? 'incoming' : 'mechanical';
  const mechanical = briefSource === 'mechanical' && note !== null;
  const withNote: ContinuityHandoff = { ...handoff, briefSource, briefNote: mechanical ? note.text : null, briefNoteCode: mechanical ? note.code : null };
  const own = await ctx.ports.mechanicalBrief(sessionId, withNote);
  // Not having it never holds the handoff up.
  const addendum = await ctx.ports.briefAddendum(sessionId).catch(() => null);
  await ctx.ports.writeBrief(sessionId, handoff.briefFile, [written, own, addendum].filter((part): part is string => !!part).join('\n\n---\n\n'));
  ctx.record('handoff_brief', briefSource === 'mechanical' ? `mechanical${note ? `：${note.text}` : ''}` : briefSource, handoff.id);
  return enter(ctx, withNote, 'switching');
}

export async function advanceHandoff(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff): Promise<HandoffOutcome> {
  const outcome = await step(ctx, sessionId, handoff);
  // Once the new conversation is known, the handoff is written onto it
  // (session-timeline §4.2); a write that didn't work is tried again.
  if (outcome.kind === 'continue') return { kind: 'continue', handoff: await markSegment(ctx, sessionId, outcome.handoff) };
  if (outcome.kind === 'done') await markSegment(ctx, sessionId, handoff);
  return outcome;
}

/** What is written on the conversation a handoff started. */
export function segmentRecord(ctx: Pick<HandoffContext, 'policy'>, handoff: ContinuityHandoff): ModuleHandoffRecord {
  return {
    handoffId: handoff.id,
    trigger: handoff.trigger,
    fromConversationId: handoff.fromConversationId,
    briefSource: handoff.briefSource,
    source: handoffSourceOf(ctx, handoff),
    briefNote: handoff.briefNote,
    briefNoteCode: handoff.briefNoteCode ?? null,
    confirm: handoffConfirmOf(ctx, handoff),
    briefAmended: handoff.briefAmended ?? null,
    briefFile: handoff.briefFile,
  };
}

async function markSegment(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff): Promise<ContinuityHandoff> {
  if (handoff.segmentMarked || !handoff.toConversationId) return handoff;
  const marked = await ctx.ports.markHandoffSegment(sessionId, handoff.toConversationId, segmentRecord(ctx, handoff)).catch(() => false);
  return marked ? { ...handoff, segmentMarked: true } : handoff;
}

async function step(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff): Promise<HandoffOutcome> {
  const view = await ctx.ports.readSession(sessionId);
  if (!view) return { kind: 'failed', reason: t('continuity.handoff.sessionGone') };
  switch (handoff.stage) {
    case 'writing_brief':
      return writingBrief(ctx, sessionId, handoff, view);
    case 'switching':
      return switching(ctx, sessionId, handoff, view);
    case 'briefing':
      return briefing(ctx, sessionId, handoff, view);
    case 'reporting':
      return reporting(ctx, sessionId, handoff, view);
    case 'awaiting_confirmation':
      return awaitingConfirmation(ctx, handoff, view);
  }
}

/**
 * The CLI being left is at its input box, ready for a message: idle, and,
 * after an interrupt, settled. A turn in progress is interrupted when the
 * handoff says so, or once it has been waited on long enough.
 */
async function readyForMessage(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff, view: SessionView): Promise<
  { ready: true } | { ready: false; handoff: ContinuityHandoff }
> {
  if (view.phase === 'replying' && (handoff.interrupt || since(ctx, handoff.stageSince) > TURN_WAIT_MS) && !handoff.interruptedAt) {
    await ctx.ports.interrupt(sessionId);
    return { ready: false, handoff: { ...handoff, interrupt: true, interruptedAt: ctx.now.toISOString() } };
  }
  if (view.phase !== 'idle') return { ready: false, handoff };
  if (handoff.interruptedAt && since(ctx, handoff.interruptedAt) < SETTLE_AFTER_INTERRUPT_MS) return { ready: false, handoff };
  return { ready: true };
}

async function writingBrief(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff, view: SessionView): Promise<HandoffOutcome> {
  const fallBack = async (note: BriefNote) => ({ kind: 'continue' as const, handoff: await assembleBrief(ctx, sessionId, handoff, null, note) });
  if (handoff.skipBrief) return fallBack(briefNote('user_skipped'));
  if (view.conversationId !== handoff.fromConversationId || !view.running) return fallBack(briefNote('cli_gone'));
  if (!handoff.sentAt) {
    if (!asksForBrief(ctx, handoff)) {
      // Waited out, or long enough: then the switch interrupts it, as when the user said to.
      const waited = since(ctx, handoff.stageSince) > TURN_WAIT_MS;
      if (isReplyUnderWay(view) && !handoff.interrupt && !waited) return { kind: 'continue', handoff };
      return { kind: 'continue', handoff: await appsBrief(ctx, sessionId, waited ? { ...handoff, interrupt: true } : handoff) };
    }
    const ready = await readyForMessage(ctx, sessionId, handoff, view);
    if (!ready.ready) {
      // An interrupt that never brings the CLI back to its input box.
      if (handoff.interruptedAt && since(ctx, handoff.interruptedAt) > BLOCKED_GIVE_UP_MS) return fallBack(briefNote('never_settled'));
      return { kind: 'continue', handoff: ready.handoff };
    }
    const outcome = await ctx.ports.send(sessionId, HANDOFF_PROMPTS.writeBrief(handoff.briefPath));
    if (outcome.status === 'sent') return { kind: 'continue', handoff: { ...handoff, sentAt: ctx.now.toISOString() } };
    if (outcome.status === 'failed') return fallBack(briefNote('send_failed', { reason: outcome.reason }));
    return since(ctx, handoff.stageSince) > BLOCKED_GIVE_UP_MS ? fallBack(briefNote('waiting_elsewhere')) : { kind: 'continue', handoff };
  }
  const elapsed = since(ctx, handoff.sentAt);
  if (elapsed < OWN_SEND_SLACK_MS) return { kind: 'continue', handoff };
  // A request that arrived cut short can't be trusted to be followed (it
  // may write somewhere else entirely); the CLI's turn is left alone.
  const delivered = await ctx.ports.checkDelivered(sessionId, HANDOFF_PROMPTS.writeBrief(handoff.briefPath), handoff.sentAt);
  if (delivered === 'partial') return fallBack(briefNote('cut_short'));
  // A CLI past its limit may not take the request in: given up on now, not at the brief's full time limit.
  if (delivered === 'missing' && elapsed > MISSING_GIVE_UP_MS) return fallBack(briefNote('never_arrived'));
  // Ran out while writing it.
  const hit = await ctx.ports.readLimitHit(sessionId);
  if (hit && Date.parse(hit.hit.at) > Date.parse(handoff.sentAt)) return fallBack(briefNote('limit_while_writing'));
  if (elapsed > ctx.policy.selfBriefTimeoutSeconds * 1000) {
    const late = await ctx.ports.findBrief(sessionId, handoff.briefFile);
    return late?.trim()
      ? { kind: 'continue', handoff: await assembleBrief(ctx, sessionId, handoff, late, null) }
      : fallBack(briefNote('timed_out'));
  }
  if (view.phase !== 'idle') return { kind: 'continue', handoff };
  const text = await ctx.ports.findBrief(sessionId, handoff.briefFile);
  if (text?.trim()) return { kind: 'continue', handoff: await assembleBrief(ctx, sessionId, handoff, text, null) };
  return elapsed > IDLE_WITHOUT_BRIEF_MS ? fallBack(briefNote('no_brief_written')) : { kind: 'continue', handoff };
}

/** Whether a reply that began after the brief is waited out: not when the user said to interrupt, nor when the brief was given up on (the CLI may be in that very turn). */
function waitsForReply(handoff: ContinuityHandoff): boolean {
  return !handoff.interrupt && !handoff.skipBrief && handoff.trigger !== 'limit_hit'
    && (!handoff.briefNoteCode || handoff.briefNoteCode === 'mechanical_only');
}

async function switching(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff, view: SessionView): Promise<HandoffOutcome> {
  if (!handoff.sentAt) {
    if (handoff.relaunch) return relaunching(ctx, sessionId, handoff, view);
    if (view.conversationId !== handoff.fromConversationId) return { kind: 'failed', reason: t('continuity.handoff.conversationChanged') };
    // The relaunch interrupts a reply itself where the CLI has a verified
    // interrupt; one that can't be is retried until the turn ends. One that
    // began since the brief was written is waited out like any other, unless
    // the user said not to or the turn was already waited on long enough.
    const waits = waitsForReply(handoff);
    if (waits && isReplyUnderWay(view)) return { kind: 'continue', handoff: enter(ctx, handoff, 'writing_brief') };
    const result = await ctx.ports.switchProfile(sessionId, handoff.toProfileId, {
      expectedConversationId: handoff.fromConversationId, ...(handoff.permissionMode ? { permissionMode: handoff.permissionMode } : {}), ...(waits ? { unlessReplying: true } : {}),
    });
    // The next look waits for it.
    if (!result.ok && result.replying) return { kind: 'continue', handoff };
    if (result.ok) return { kind: 'continue', handoff: { ...handoff, sentAt: ctx.now.toISOString(), switchBlocked: null } };
    if (view.phase !== 'idle' && since(ctx, handoff.stageSince) <= BLOCKED_GIVE_UP_MS) {
      // Said once, as it starts, rather than only when it is given up on.
      if (handoff.switchBlocked?.reason === result.reason) return { kind: 'continue', handoff };
      ctx.record('handoff_waiting', result.reason, handoff.id);
      ctx.notify(t('continuity.push.switchWaitsForTurn', { label: handoff.toLabel, reason: result.reason }), 'continuity.progress');
      return { kind: 'continue', handoff: { ...handoff, switchBlocked: { reason: result.reason, since: ctx.now.toISOString() } } };
    }
    return { kind: 'failed', reason: handoff.switchBlocked ? t('continuity.handoff.turnNeverEnded', { reason: result.reason }) : result.reason };
  }
  const arrived = view.conversationId !== null && view.conversationId !== handoff.fromConversationId && view.running && !view.switching;
  if (arrived) {
    ctx.record('handoff_switched', handoff.toLabel, handoff.id);
    // A fresh look at the new CLI's screen; how often it was started again stays.
    const guard: LaunchGuard = { ...newLaunchGuard(), relaunches: handoff.guard?.relaunches ?? 0 };
    return { kind: 'continue', handoff: { ...enter(ctx, handoff, 'briefing'), toConversationId: view.conversationId, deliveredAt: null, guard } };
  }
  // The relaunch was rolled back, or never showed up.
  if (!view.switching && view.conversationId === handoff.fromConversationId && since(ctx, handoff.sentAt) > OWN_SEND_SLACK_MS * 10) {
    return { kind: 'failed', reason: t('continuity.handoff.switchFailed') };
  }
  if (handoff.relaunch && !view.switching && !view.running && view.conversationId === null && since(ctx, handoff.sentAt) > OWN_SEND_SLACK_MS * 10) {
    return { kind: 'failed', reason: t('continuity.handoff.relaunchFailed'), bare: true };
  }
  if (since(ctx, handoff.sentAt) > SWITCH_GIVE_UP_MS) return { kind: 'failed', reason: t('continuity.handoff.neverStarted'), bare: !view.running && !view.switching };
  return { kind: 'continue', handoff };
}

// The CLI taking over quit (ADR 0030): its profile is started in the same
// tmux, with no CLI to end first.
async function relaunching(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff, view: SessionView): Promise<HandoffOutcome> {
  if (view.switching) return { kind: 'continue', handoff };
  if (view.running) return { kind: 'failed', reason: t('continuity.handoff.otherCliRunning') };
  const result = await ctx.ports.launchProfile(sessionId, handoff.toProfileId, handoff.permissionMode ? { permissionMode: handoff.permissionMode } : {});
  if (!result.ok) return { kind: 'failed', reason: result.reason, bare: true };
  return { kind: 'continue', handoff: { ...handoff, sentAt: ctx.now.toISOString(), switchBlocked: null } };
}

function briefingPrompt(ctx: HandoffContext, handoff: ContinuityHandoff): string {
  const ask = handoffConfirmOf(ctx, handoff) === 'ask';
  if (handoffSourceOf(ctx, handoff) === 'incoming') return (ask ? HANDOFF_PROMPTS.briefIncomingAsk : HANDOFF_PROMPTS.briefIncomingAuto)(handoff.briefPath);
  return (ask ? HANDOFF_PROMPTS.briefAsk : HANDOFF_PROMPTS.briefAuto)(handoff.briefPath);
}

function withTail(text: string, tail: string | null | undefined): string {
  return tail ? t('format.text.withTail', { text, tail }) : text;
}

// A launch screen the brief waits on, as the handoff's event and its push word it.
const SCREEN_NOTICES = {
  needs_user: { record: 'continuity.handoff.screenNeedsYou', push: 'continuity.push.screenNeedsYou' },
  answered_still: { record: 'continuity.handoff.screenAnsweredStill', push: 'continuity.push.screenAnsweredStill' },
  answer_unsure: { record: 'continuity.handoff.screenAnswerUnsure', push: 'continuity.push.screenAnswerUnsure' },
} as const;

async function briefing(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff, view: SessionView): Promise<HandoffOutcome> {
  // Quit before it took over: before the brief went in, or during its first turn.
  if (!view.running && !view.switching) return exited(ctx, sessionId, handoff);
  const stuck = (current: ContinuityHandoff) => (since(ctx, handoff.stageSince) > BLOCKED_GIVE_UP_MS
    ? { kind: 'failed' as const, reason: t('continuity.handoff.notReadyForBrief', { path: handoff.briefPath }), tail: current.guard?.tail ?? null }
    : { kind: 'continue' as const, handoff: current });
  if (handoff.deliveredAt) {
    // In: watched through its first turn ('auto'; 'ask' reports instead).
    const watched = ctx.ports.firstMessage.firstTurn({ running: view.running, switching: view.switching, phase: view.phase, deliveredAt: handoff.deliveredAt, now: ctx.now });
    if (watched !== 'over') return { kind: 'continue', handoff };
    ctx.notify(t('continuity.push.tookOver', { label: handoff.toLabel }), 'continuity.progress');
    return { kind: 'done' };
  }
  if (handoff.sentAt) {
    // Sent: in only once its transcript shows it, whole.
    if (since(ctx, handoff.sentAt) < OWN_SEND_SLACK_MS) return { kind: 'continue', handoff };
    const { delivered, verdict } = await ctx.ports.firstMessage.arrived(sessionId, briefingPrompt(ctx, handoff), { sentAt: handoff.sentAt, resent: handoff.resent, now: ctx.now });
    if (verdict === 'wait') return { kind: 'continue', handoff };
    // Sent again once the CLI is back at its input box.
    if (verdict === 'resend') return { kind: 'continue', handoff: { ...handoff, sentAt: null, resent: handoff.resent + 1 } };
    if (verdict === 'failed') {
      return {
        kind: 'failed',
        reason: delivered === 'partial'
          ? t('continuity.handoff.briefCutTwice', { path: handoff.briefPath })
          : t('continuity.handoff.briefNeverArrived', { path: handoff.briefPath }),
      };
    }
    if (handoffConfirmOf(ctx, handoff) !== 'ask') return { kind: 'continue', handoff: { ...handoff, deliveredAt: ctx.now.toISOString() } };
    return { kind: 'continue', handoff: { ...enter(ctx, handoff, 'reporting'), sentAt: handoff.sentAt, deliveredAt: ctx.now.toISOString() } };
  }
  if (!view.running || view.phase !== 'idle') return stuck(handoff);
  // Typed only into the CLI's own input box (ADR 0030).
  const { look, guard } = await ctx.ports.firstMessage.look(sessionId, handoff.guard ?? newLaunchGuard(), ctx.now);
  const current = { ...handoff, guard };
  if (look.do === 'answered') return { kind: 'continue', handoff: current };
  if (look.do === 'notice') {
    if (look.about === 'unknown_screen') {
      ctx.record('handoff_waiting', withTail(t('continuity.handoff.unknownScreen'), look.tail), handoff.id);
      ctx.notify(withTail(t('continuity.push.unknownScreen', { label: handoff.toLabel }), look.tail), 'continuity.needs_you');
    } else {
      const { screen } = look;
      const words = SCREEN_NOTICES[look.about];
      ctx.record('handoff_waiting', withTail(t(words.record, { screen }), look.tail), handoff.id);
      ctx.notify(withTail(t(words.push, { label: handoff.toLabel, screen }), look.tail), 'continuity.needs_you');
    }
    return { kind: 'continue', handoff: current };
  }
  if (look.do === 'wait') return stuck(current);
  const outcome = await ctx.ports.send(sessionId, briefingPrompt(ctx, handoff));
  if (outcome.status === 'failed') return { kind: 'failed', reason: outcome.reason };
  if (outcome.status === 'blocked') return stuck(current);
  return { kind: 'continue', handoff: { ...current, sentAt: ctx.now.toISOString() } };
}

// The CLI taking over quit before it took over. One that quit to finish
// updating itself is started again once (same profile, same tmux) and
// given the brief again; otherwise the handoff failed, with what its
// screen ended on — never done.
async function exited(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff): Promise<HandoffOutcome> {
  const guard = handoff.guard ?? newLaunchGuard();
  const after = await ctx.ports.firstMessage.afterExit(sessionId, guard);
  if (!after.relaunch) {
    const reason = t(handoff.deliveredAt ? 'continuity.handoff.exitedInFirstTurn' : 'continuity.handoff.exitedBeforeTakeover');
    return { kind: 'failed', reason, tail: after.tail, bare: true };
  }
  ctx.record('handoff_relaunched', t('continuity.handoff.relaunchedAfterUpdate', { label: handoff.toLabel }), handoff.id);
  ctx.notify(t('continuity.push.relaunchedAfterUpdate', { label: handoff.toLabel }), 'continuity.progress');
  return {
    kind: 'continue',
    handoff: {
      ...enter(ctx, handoff, 'switching'), relaunch: true, toConversationId: null, deliveredAt: null, segmentMarked: false,
      guard: { ...newLaunchGuard(), relaunches: guard.relaunches + 1, tail: after.tail },
    },
  };
}

// The new CLI reads the brief and reports back; the go-ahead is offered
// once that turn is over, not while it is still reading.
async function reporting(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff, view: SessionView): Promise<HandoffOutcome> {
  // Quit before its report: it never took over (ADR 0030).
  if (!view.running && !view.switching) return exited(ctx, sessionId, handoff);
  if (!view.running || view.conversationId !== handoff.toConversationId) return { kind: 'done' };
  if (view.phase === 'idle' && since(ctx, handoff.sentAt) > OWN_SEND_SLACK_MS) {
    const briefAmended = handoffSourceOf(ctx, handoff) === 'incoming' ? await amended(ctx, sessionId, handoff) : handoff.briefAmended ?? null;
    ctx.notify(t('continuity.push.reported', { label: handoff.toLabel }), 'continuity.progress');
    // Written on the conversation again, now with briefAmended.
    const segmentMarked = briefAmended === (handoff.briefAmended ?? null) ? handoff.segmentMarked : false;
    return { kind: 'continue', handoff: { ...enter(ctx, handoff, 'awaiting_confirmation'), sentAt: handoff.sentAt, briefAmended, segmentMarked } };
  }
  return { kind: 'continue', handoff };
}

// Whether the CLI taking over added its notes: the brief changed after it
// was told to read it, and has the heading it was asked to write under.
async function amended(ctx: HandoffContext, sessionId: string, handoff: ContinuityHandoff): Promise<boolean> {
  const brief = await ctx.ports.readBriefMeta(sessionId, handoff.briefFile).catch(() => null);
  if (!brief || !handoff.sentAt) return false;
  return Date.parse(brief.modifiedAt) > Date.parse(handoff.sentAt) && hasIncomingNotes(brief.text);
}

function awaitingConfirmation(ctx: HandoffContext, handoff: ContinuityHandoff, view: SessionView): HandoffOutcome {
  // The user answered it in the chat themselves, or moved on.
  if (!view.running || view.conversationId !== handoff.toConversationId) return { kind: 'done' };
  if (view.lastSentAt && Date.parse(view.lastSentAt) > Date.parse(handoff.stageSince)) return { kind: 'done' };
  return { kind: 'continue', handoff };
}

/** The user's go-ahead (POST …/handoff/confirm). */
export async function confirmHandoff(ctx: HandoffContext, sessionId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const view = await ctx.ports.readSession(sessionId);
  if (view?.phase !== 'idle') return { ok: false, reason: t('continuity.handoff.stillReplying') };
  const outcome = await ctx.ports.send(sessionId, HANDOFF_PROMPTS.confirm);
  return outcome.status === 'sent' ? { ok: true } : { ok: false, reason: outcome.reason };
}

/** The user's "interrupt now" while the handoff waits for the turn to end. */
export function interruptNow(handoff: ContinuityHandoff): ContinuityHandoff {
  return { ...handoff, interrupt: true };
}
