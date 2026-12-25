import type { ContinuityDefaults, ContinuityPending } from '../../contract/continuity.js';
import { t, type MessageKey } from '../../i18n/index.js';
import { formatWakeTime } from '../../i18n/time-words.js';
import type { HandoffDriver } from './handoff-driver.js';
import type { Notify } from './notify.js';
import {
  decideCliWake, decideWake, effectivePolicy, monitorDecision, planForCliResume, planForHit, postponeOrDrop, resumesWithinDay, type DropReason,
} from './policy.js';
import type { ContinuityPorts, SessionView } from './ports.js';
import { record, sessionOf, type ContinuityState, type SessionState } from './state.js';

// What is done about a session's usage limit: noticing it is low or hit
// (then waiting for the reset, or handing over), and sending the carry-on
// once it is due. Changes the state it is given; the caller loads and saves it.

const DROP_NOTICES: Partial<Record<DropReason, MessageKey>> = {
  cli_not_running: 'continuity.push.resetCliGone',
  prompt_waiting: 'continuity.push.resetPromptWaiting',
  daily_cap: 'continuity.push.resetDailyCap',
  cli_did_not_resume: 'continuity.push.resetCliDidNotResume',
};

export type LimitResume = {
  /** One look at a session: low quota (handoff mode) and a new limit hit. Whether anything changed. */
  scanSession(state: ContinuityState, sessionId: string): Promise<boolean>;
  /** Acts on every carry-on that is due. Whether anything changed. */
  wakeDue(state: ContinuityState): Promise<boolean>;
};

export function createLimitResume(ports: ContinuityPorts, notify: Notify, handoffs: HandoffDriver): LimitResume {
  async function scanSession(state: ContinuityState, sessionId: string): Promise<boolean> {
    const seen = await ports.readSession(sessionId);
    if (!seen?.running || seen.switching || seen.conversationId === null) return false;
    const conversationId = seen.conversationId;
    const current = { ...seen, conversationId };
    const existing = state.sessions[sessionId];
    // A handoff in progress is driven by the handoff driver (advanceAll).
    if (existing?.handoff) return false;
    const policy = effectivePolicy(state.defaults, existing?.override ?? {});
    const now = ports.now();
    if (await watchQuota(state, sessionId, policy, current, now)) return true;
    // A turn still going (or a CLI coming up) may yet move past a hit.
    if (seen.phase !== 'idle') return false;
    const found = await ports.readLimitHit(sessionId);
    if (!found) return false;
    if (existing?.lastHit?.conversationId === found.conversationId && existing.lastHit.at === found.hit.at) return false;
    const session = sessionOf(state, sessionId);
    session.lastHit = { conversationId: found.conversationId, at: found.hit.at };
    session.unhandled = null;
    if (seen.accountId && found.hit.resetsAt && Date.parse(found.hit.resetsAt) > now.getTime()) {
      await ports.recordAccountLimit(seen.accountId, found.hit.resetsAt);
    }
    session.resumedAt = resumesWithinDay(session.resumedAt, now);
    const cliResumesAt = found.hit.cliResumesAt ?? null;
    const plan = cliResumesAt
      ? planForCliResume(policy, cliResumesAt, now)
      : planForHit(policy, found.hit, session.resumedAt.length, now);
    const what = found.hit.message || found.hit.limitType || 'usage limit';
    if (plan.kind !== 'ignore' && plan.kind !== 'stale' && policy.mode === 'handoff' && session.noHandoffFor !== conversationId) {
      const target = await handoffs.pickTarget(state, policy, current, now);
      if (target) {
        notify(sessionId, t('continuity.push.limitHandoff', { label: target.label }), 'continuity.progress');
        await handoffs.start(state, sessionId, session, current, 'limit_hit', target, now);
        return true;
      }
      record(session, 'no_target', what, now);
    }
    switch (plan.kind) {
      case 'ignore': {
        // Off: nothing is carried on, but the user is still told.
        record(session, 'detected', what, now);
        session.unhandled = { conversationId: found.conversationId, hit: found.hit, reason: 'off' };
        const resetsAt = found.hit.resetsAt && Date.parse(found.hit.resetsAt) > now.getTime() ? found.hit.resetsAt : null;
        notify(sessionId, resetsAt
          ? t('continuity.push.limitOff', { time: formatWakeTime(resetsAt, now) })
          : t('continuity.push.limitOffNoResetTime'), 'continuity.needs_you');
        break;
      }
      case 'stale':
        record(session, 'detected', `stale: ${what}`, now);
        break;
      case 'schedule':
        if (cliResumesAt) {
          session.pending = { conversationId: found.conversationId, hit: found.hit, wakeAt: plan.wakeAt, postponed: 0, by: 'cli' };
          record(session, 'cli_will_resume', cliResumesAt, now);
          notify(sessionId, t('continuity.push.limitCliResumes', { time: formatWakeTime(cliResumesAt, now) }), 'continuity.progress');
          break;
        }
        session.pending = { conversationId: found.conversationId, hit: found.hit, wakeAt: plan.wakeAt, postponed: 0 };
        record(session, 'scheduled', plan.wakeAt, now);
        notify(sessionId, t('continuity.push.limitScheduled', { time: formatWakeTime(plan.wakeAt, now) }), 'continuity.progress');
        break;
      case 'no_reset_time':
        session.pending = null;
        session.unhandled = { conversationId: found.conversationId, hit: found.hit, reason: 'no_reset_time' };
        record(session, 'no_reset_time', what, now);
        notify(sessionId, t('continuity.push.limitNoResetTime'), 'continuity.needs_you');
        break;
      case 'daily_cap':
        session.pending = null;
        session.unhandled = { conversationId: found.conversationId, hit: found.hit, reason: 'daily_cap' };
        record(session, 'daily_cap', String(plan.count), now);
        notify(sessionId, t('continuity.push.limitDailyCap', { count: plan.count }), 'continuity.needs_you');
        break;
    }
    return true;
  }

  // Handoff mode: hand over before the limit is hit. Once per conversation.
  async function watchQuota(
    state: ContinuityState, sessionId: string, policy: ContinuityDefaults, seen: SessionView & { conversationId: string }, now: Date,
  ): Promise<boolean> {
    if (policy.mode !== 'handoff' || !seen.accountId) return false;
    const existing = state.sessions[sessionId];
    if (existing?.monitored === seen.conversationId || existing?.pending) return false;
    const quota = await ports.readQuota(seen.accountId);
    const remaining = quota?.remainingPercent ?? null;
    const decision = monitorDecision({ policy, phase: seen.phase, remainingPercent: remaining, lastTurnAt: seen.lastTurnAt, now });
    if (decision === 'refresh') ports.refreshQuota();
    if (decision !== 'soft' && decision !== 'hard') return false;
    const session = sessionOf(state, sessionId);
    session.monitored = seen.conversationId;
    const target = await handoffs.pickTarget(state, policy, seen, now);
    if (!target) {
      record(session, 'no_target', `${remaining}%`, now);
      notify(sessionId, t('continuity.push.lowNoTarget', { remaining }), 'continuity.needs_you');
      return true;
    }
    notify(sessionId, t('continuity.push.lowHandoff', { remaining, label: target.label }), 'continuity.progress');
    await handoffs.start(state, sessionId, session, seen, decision, target, now);
    return true;
  }

  async function wakeSession(state: ContinuityState, sessionId: string, session: SessionState, pending: ContinuityPending): Promise<void> {
    const now = ports.now();
    session.resumedAt = resumesWithinDay(session.resumedAt, now);
    const policy = effectivePolicy(state.defaults, session.override);
    const seen = await ports.readSession(sessionId);
    const current = seen?.running ? await ports.readLimitHit(sessionId) : null;
    const observed = {
      policy, session: seen, currentHit: current?.conversationId === pending.conversationId ? current.hit : null, recentResumes: session.resumedAt.length,
    };
    if (pending.by === 'cli') {
      const checked = decideCliWake(pending, observed);
      session.pending = null;
      if (checked.kind === 'resumed') {
        record(session, 'resumed', 'cli', now);
        return;
      }
      record(session, 'dropped', checked.reason, now);
      const notice = DROP_NOTICES[checked.reason];
      if (notice) notify(sessionId, t(notice), 'continuity.needs_you');
      if (checked.reason === 'session_gone') delete state.sessions[sessionId];
      return;
    }
    let decision = decideWake(pending, observed, now);
    if (decision.kind === 'send') {
      const outcome = await ports.send(sessionId, policy.resumePrompt);
      if (outcome.status === 'sent') {
        session.pending = null;
        session.resumedAt.push(now.toISOString());
        record(session, 'resumed', null, now);
        notify(sessionId, t('continuity.push.resumed'), 'continuity.progress');
        return;
      }
      if (outcome.status === 'failed') {
        session.pending = null;
        record(session, 'send_failed', outcome.reason, now);
        notify(sessionId, t('continuity.push.resumeFailed', { reason: outcome.reason }), 'continuity.needs_you');
        return;
      }
      decision = postponeOrDrop(pending, now);
    }
    if (decision.kind === 'postpone') {
      session.pending = { ...pending, wakeAt: decision.wakeAt, postponed: pending.postponed + 1 };
      record(session, 'postponed', decision.wakeAt, now);
      return;
    }
    if (decision.kind === 'drop') {
      session.pending = null;
      record(session, 'dropped', decision.reason, now);
      const notice = DROP_NOTICES[decision.reason];
      if (notice) notify(sessionId, t(notice), 'continuity.needs_you');
      if (decision.reason === 'session_gone') delete state.sessions[sessionId];
    }
  }

  async function wakeDue(state: ContinuityState): Promise<boolean> {
    const now = ports.now().getTime();
    let changed = false;
    for (const [id, session] of Object.entries(state.sessions)) {
      const pending = session.pending;
      if (!pending || Date.parse(pending.wakeAt) > now) continue;
      try {
        await wakeSession(state, id, session, pending);
      } catch (err) {
        console.error(`[continuity] carry-on for session ${id} failed`, err);
        session.pending = null;
        record(session, 'send_failed', (err as Error).message, ports.now());
      }
      changed = true;
    }
    return changed;
  }

  return { scanSession, wakeDue };
}
