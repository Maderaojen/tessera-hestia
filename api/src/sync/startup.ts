import { RUNTIME_DEAD_STABILITY_MS, RUNTIME_STARTUP_GIVE_UP_MS, RUNTIME_STARTUP_GRACE_MS } from '../config.js';
import type { SessionLiveness } from '../multiplexer/index.js';
import { trackerFor } from './tracker.js';

export type StartupVerdict =
  | { verdict: 'confirmed' }
  // ended: the launch line ran and returned (its end mark); timed_out: no
  // CLI within RUNTIME_STARTUP_GIVE_UP_MS and no sign it ever ran.
  | { verdict: 'failed'; why: 'ended' | 'timed_out' }
  // grace: dead, but too soon after dispatch to tell "not exec'd yet" from
  // "exited"; slow: past the grace, the shell still on screen with no sign
  // the line ran (a busy host); stabilizing: dead with a reason to fail,
  // not yet for long enough; unknown: nothing positive either way.
  | { verdict: 'waiting'; reason: 'grace' | 'slow' | 'stabilizing' | 'unknown' };

/**
 * The one rule every CLI transition (launch, app /clear relaunch,
 * conversation switch, Claude resume) uses after its launch command was
 * dispatched: alive confirms; unknown waits; dead fails once the pane has
 * stayed dead across polls and either the launch line's end mark says it
 * ran and returned (`ended`), or the give-up time has passed. Before
 * that, a dead pane is waited on: within the grace as usual, after it as
 * slow (the shell may not have got to the line yet).
 * `attemptKey` scopes the dead observation to one attempt, so a new attempt
 * never inherits an old one's clock. A session has at most one pending
 * transition, so one observation slot per session suffices.
 */
export function judgeStartup(
  sessionId: string,
  attemptKey: string,
  liveness: SessionLiveness,
  dispatchedAt: string | null,
  ended: boolean | null = null,
  now = Date.now(),
): StartupVerdict {
  const tracker = trackerFor(sessionId);
  if (liveness !== 'dead') {
    tracker.startupDead = undefined;
    return liveness === 'alive' ? { verdict: 'confirmed' } : { verdict: 'waiting', reason: 'unknown' };
  }
  // An absent or unparsable dispatch time, or a clock that moved backwards,
  // keeps waiting: failing here could invite a duplicate launch.
  const ageMs = now - Date.parse(dispatchedAt ?? '');
  if (!Number.isFinite(ageMs) || ageMs < 0) {
    tracker.startupDead = undefined;
    return { verdict: 'waiting', reason: 'grace' };
  }
  const why = ended === true ? 'ended' : ageMs >= RUNTIME_STARTUP_GIVE_UP_MS ? 'timed_out' : null;
  if (!why) {
    tracker.startupDead = undefined;
    return { verdict: 'waiting', reason: ageMs < RUNTIME_STARTUP_GRACE_MS ? 'grace' : 'slow' };
  }
  const observation = tracker.startupDead;
  if (!observation || observation.attemptKey !== attemptKey) {
    tracker.startupDead = { attemptKey, since: now };
    return { verdict: 'waiting', reason: 'stabilizing' };
  }
  if (now - observation.since < RUNTIME_DEAD_STABILITY_MS) return { verdict: 'waiting', reason: 'stabilizing' };
  tracker.startupDead = undefined;
  return { verdict: 'failed', why };
}

/** Forget any dead observation, e.g. when the attempt ended some other way. */
export function forgetStartupObservation(sessionId: string): void {
  trackerFor(sessionId).startupDead = undefined;
}
