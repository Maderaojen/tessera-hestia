import { MISSING_GIVE_UP_MS, OWN_SEND_SLACK_MS } from '../contract/send-stages.js';
import { MAX_RELAUNCHES, type LaunchGuard } from '../contract/launch-guard.js';
import type { TurnPhase } from '../contract/sessions.js';
import type { LaunchScreen, LaunchScreenKind } from '../runtimes/launch-screen.js';
import { launchScreenAction } from '../runtimes/launch-screen-policy.js';

// The first message after a launch,
// decided from one look at a time, so a caller stepping a state machine
// (spawn/startup.ts, continuity/handoff.ts) can stop and pick up anywhere:
//   beforeFirstMessage  typed only into the CLI's own input box
//   confirmFirstDelivery  in only once its transcript shows it, whole
//   watchFirstTurn  taken over only once the CLI got through its first turn
//   afterExit  a CLI that quit to finish updating itself is started again
//              once; any other quit is the user's to look at
// Pure: the caller reads the pane and the session, and keeps the guard.

// How long an unknown screen is waited on before the user is told.
export const UNKNOWN_NOTICE_MS = 60_000;
// After a launch screen was answered on the user's behalf (Skip in an
// update menu), how long it may stay on screen.
export const ANSWER_SETTLE_MS = 10_000;
// A message with no conversation bound to read it from (unknown) is sent
// again after this, longer than one the transcript shows nothing of
// (MISSING_GIVE_UP_MS): a CLI just started can take a moment to be bound.
export const FIRST_DELIVERY_GIVE_UP_MS = 60_000;
const MAX_RESENDS = 1;
// The CLI is watched through its first turn, at most this long.
export const FIRST_TURN_WATCH_MS = 2 * 60_000;

/** One look at the pane: what it is, and its last lines for the user. */
export type ScreenReading = { screen: LaunchScreen; tail: string };

export type BeforeFirst =
  | { do: 'send' }
  | { do: 'wait' }
  // Answer a launch screen on the user's behalf, the way its catalog entry
  // says (Codex's update menu: its own Esc, i.e. Skip).
  | { do: 'answer'; kind: LaunchScreenKind; choice: string }
  // Tell the user, with the screen's tail; nothing is typed. `needs_user`:
  // a screen that is theirs to answer (sign-in, first-run setup, …), told
  // at once; `answered_still`: answered for them, and still up.
  | { do: 'notice'; about: 'unknown_screen'; tail: string }
  | { do: 'notice'; about: 'needs_user' | 'answered_still'; kind: LaunchScreenKind; tail: string };

function since(iso: string | null, now: Date): number {
  return iso ? now.getTime() - Date.parse(iso) : 0;
}

/** The screen answered on the user's behalf, if any (records before `answered` kept only the update's Skip). */
export function answeredScreen(guard: LaunchGuard): { kind: string; at: string } | null {
  return guard.answered ?? (guard.updateSkippedAt ? { kind: 'update_prompt', at: guard.updateSkippedAt } : null);
}

/**
 * What to do about the first message now. The guard comes back updated.
 * A screen in the CLI's catalog is handled as runtimes/launch-screen-policy.ts says
 * for a first message; the trust prompt is left to the caller, who knows
 * whether the user agreed to the folder.
 */
export function beforeFirstMessage(reading: ScreenReading | null, guard: LaunchGuard, now: Date): { decision: BeforeFirst; guard: LaunchGuard } {
  const at = now.toISOString();
  if (!reading) return { decision: { do: 'wait' }, guard };
  const { screen, tail } = reading;
  if (screen.kind === 'input_ready' || screen.kind === 'unverified') {
    return { decision: { do: 'send' }, guard: { ...guard, unknownSince: null, noticeAt: null } };
  }
  if (screen.kind === 'unknown') {
    const next = { ...guard, unknownSince: guard.unknownSince ?? at };
    if (next.noticeAt || since(next.unknownSince, now) <= UNKNOWN_NOTICE_MS) return { decision: { do: 'wait' }, guard: next };
    return { decision: { do: 'notice', about: 'unknown_screen', tail }, guard: { ...next, noticeAt: at, tail } };
  }
  const known = { ...guard, unknownSince: null };
  if (screen.kind === 'workspace_trust') return { decision: { do: 'wait' }, guard: known };
  const action = launchScreenAction(screen.kind, 'first_message');
  switch (action.do) {
    // A CLI that updated itself and quit is seen as exited once the app notices (afterExit).
    case 'wait':
      return { decision: { do: 'wait' }, guard: known };
    case 'answer': {
      const answered = answeredScreen(guard);
      if (answered?.kind !== screen.kind) {
        return { decision: { do: 'answer', kind: screen.kind, choice: action.choice }, guard: { ...known, answered: { kind: screen.kind, at } } };
      }
      if (since(answered.at, now) <= ANSWER_SETTLE_MS || guard.noticeAt) return { decision: { do: 'wait' }, guard: known };
      return { decision: { do: 'notice', about: 'answered_still', kind: screen.kind, tail }, guard: { ...known, noticeAt: at, tail } };
    }
    case 'ask_user':
    case 'leave':
      if (guard.noticeAt) return { decision: { do: 'wait' }, guard: known };
      return { decision: { do: 'notice', about: 'needs_user', kind: screen.kind, tail }, guard: { ...known, noticeAt: at, tail } };
  }
}

/** The user is told now (e.g. an answer couldn't be confirmed): written on the guard. */
export function noticed(guard: LaunchGuard, tail: string | null, now: Date): LaunchGuard {
  return { ...guard, noticeAt: now.toISOString(), tail };
}

/**
 * Whether the first message is in. Only the transcript showing it whole
 * ('exact', which needs the conversation bound) counts; 'unknown' means
 * nothing is bound to read yet, never that it arrived.
 */
export function confirmFirstDelivery(input: {
  delivered: 'exact' | 'partial' | 'missing' | 'unknown'; sentAt: string; now: Date; resent: number;
}): 'delivered' | 'wait' | 'resend' | 'failed' {
  if (input.delivered === 'exact') return 'delivered';
  const waited = since(input.sentAt, input.now);
  if (input.delivered === 'missing' && waited <= MISSING_GIVE_UP_MS) return 'wait';
  if (input.delivered === 'unknown' && waited <= FIRST_DELIVERY_GIVE_UP_MS) return 'wait';
  return input.resent < MAX_RESENDS ? 'resend' : 'failed';
}

/** The CLI after its first message arrived: still on it, through it, or gone. */
export function watchFirstTurn(input: {
  running: boolean; switching: boolean; phase: TurnPhase | null; deliveredAt: string; now: Date;
}): 'watching' | 'over' | 'exited' {
  if (!input.running && !input.switching) return 'exited';
  const waited = since(input.deliveredAt, input.now);
  // Its turn ended, or it is at work asking for a go-ahead: it took over.
  if (input.running && !input.switching && input.phase === 'awaiting_approval') return 'over';
  if (input.running && !input.switching && input.phase === 'idle' && waited > OWN_SEND_SLACK_MS) return 'over';
  return waited > FIRST_TURN_WATCH_MS ? 'over' : 'watching';
}

/**
 * The CLI quit before taking over. Started again (same profile, same tmux)
 * only when its screen says it quit to finish updating itself, and at most
 * MAX_RELAUNCHES times; otherwise it is the user's, with the screen's tail.
 */
export function afterExit(reading: ScreenReading | null, guard: LaunchGuard):
  | { relaunch: true; why: 'cli_updated'; tail: string }
  | { relaunch: false; tail: string | null } {
  if (reading?.screen.kind === 'cli_updated' && guard.relaunches < MAX_RELAUNCHES) return { relaunch: true, why: 'cli_updated', tail: reading.tail };
  return { relaunch: false, tail: reading?.tail ?? null };
}
