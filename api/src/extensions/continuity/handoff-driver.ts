import type { PermissionMode } from '../../contract/permissions.js';
import type { ContinuityDefaults, ContinuityHandoff, FailedHandoff, HandoffConfirm, HandoffSource, HandoffTrigger } from '../../contract/continuity.js';
import { newLaunchGuard } from '../../contract/launch-guard.js';
import { t } from '../../i18n/index.js';
import { advanceHandoff, beginHandoff, type HandoffContext } from './handoff.js';
import type { Notify } from './notify.js';
import { effectivePolicy, selectTarget, type ProfileCandidate } from './policy.js';
import type { ContinuityPorts, SessionView } from './ports.js';
import { record, type ContinuityState, type SessionState } from './state.js';

// Which handoffs there are and what becomes of each: picking who takes over,
// starting one, moving those under way a step on (the steps themselves are
// handoff.ts), going on to the next profile when one fails, and reading again
// one that was recorded as done. Changes the state it is given; the caller
// loads and saves it.

// A handoff recorded as done is read again (recoverLost) only this
// soon after, and only when the CLI it started quit this soon after it.
export const LOST_HANDOFF_WINDOW_MS = 24 * 60 * 60_000;
const LOST_HANDOFF_EXIT_MS = 10 * 60_000;

/** Who takes over: a launch profile. */
export type HandoffTarget = { id: string; label: string };

export type HandoffDriver = {
  // The chain's next profile for this session, from what is known of each
  // account now; null when nobody can take over.
  pickTarget(state: ContinuityState, policy: ContinuityDefaults, seen: SessionView, now: Date): Promise<HandoffTarget | null>;
  start(
    state: ContinuityState, sessionId: string, session: SessionState, seen: SessionView & { conversationId: string },
    trigger: HandoffTrigger, target: HandoffTarget, now: Date, interrupt?: boolean,
    choices?: { source?: HandoffSource; confirm?: HandoffConfirm; permissionMode?: PermissionMode },
  ): Promise<void>;
  // What a step of this session's handoff works with (handoff.ts).
  contextOf(state: ContinuityState, sessionId: string, session: SessionState, now: Date): HandoffContext;
  // Whether anything changed, for both.
  recoverLost(state: ContinuityState, sessionId: string): Promise<boolean>;
  advanceAll(state: ContinuityState): Promise<boolean>;
};

export function createHandoffDriver(ports: ContinuityPorts, notify: Notify): HandoffDriver {
  function contextOf(state: ContinuityState, sessionId: string, session: SessionState, now: Date): HandoffContext {
    return {
      ports,
      policy: effectivePolicy(state.defaults, session.override),
      now,
      record: (kind, detail, handoffId) => record(session, kind, detail, now, handoffId),
      notify: (body, event) => notify(sessionId, body, event),
    };
  }

  async function pickTarget(state: ContinuityState, policy: ContinuityDefaults, seen: SessionView, now: Date): Promise<HandoffTarget | null> {
    const profiles = await ports.listProfiles();
    const candidates: ProfileCandidate[] = [];
    for (const profile of profiles) {
      if (!policy.chain.includes(profile.id)) continue;
      const quota = profile.accountId ? await ports.readQuota(profile.accountId) : null;
      const limited = profile.accountId ? await ports.accountLimitedUntil(profile.accountId) : null;
      candidates.push({ id: profile.id, accountId: profile.accountId, remainingPercent: quota?.remainingPercent ?? null, limitedUntil: limited });
    }
    const id = selectTarget({
      chain: policy.chain, currentProfileId: seen.profileId, currentAccountId: seen.accountId,
      candidates, softRemainingPercent: policy.softRemainingPercent, now,
    });
    const profile = id ? profiles.find((p) => p.id === id) : undefined;
    return profile ? { id: profile.id, label: profile.label } : null;
  }

  async function start(
    state: ContinuityState, sessionId: string, session: SessionState, seen: SessionView & { conversationId: string },
    trigger: HandoffTrigger, target: HandoffTarget, now: Date, interrupt = false,
    choices: { source?: HandoffSource; confirm?: HandoffConfirm; permissionMode?: PermissionMode } = {},
  ): Promise<void> {
    session.pending = null;
    session.failedHandoff = null;
    session.unhandled = null;
    session.handoff = await beginHandoff(contextOf(state, sessionId, session, now), sessionId, {
      trigger, view: seen, toProfileId: target.id, toLabel: target.label, interrupt, ...choices,
    });
  }

  // A handoff recorded as done before the launch guard (ADR 0030) whose
  // CLI never took over: the last thing continuity did here, recent, and
  // the conversation it started ended by the CLI quitting with no turn at
  // all, with nothing started in the tmux since. Read again once as a
  // failure: one whose pane says the CLI quit to restart after updating is
  // started again (same profile and mode, same brief), as a live handoff
  // would be; any other is offered to the user to start again. Its events
  // then come after the handoff_done, so it is never read twice.
  async function recoverLost(state: ContinuityState, sessionId: string): Promise<boolean> {
    const session = state.sessions[sessionId];
    const done = session?.history.at(-1);
    if (!session || session.handoff || session.failedHandoff || session.pending || done?.kind !== 'handoff_done' || !done.handoffId) return false;
    const now = ports.now();
    const doneAt = Date.parse(done.at);
    if (!(now.getTime() - doneAt <= LOST_HANDOFF_WINDOW_MS)) return false;
    const seen = await ports.readSession(sessionId);
    if (!seen || seen.running || seen.switching || seen.conversationId !== null) return false;
    const started = await ports.readHandoffConversation(sessionId, done.handoffId);
    if (!started?.latest || started.turns > 0 || started.endReason !== 'cli_exit' || !started.endedAt || !started.profileId) return false;
    if (Date.parse(started.endedAt) - doneAt > LOST_HANDOFF_EXIT_MS) return false;
    const segment = started.record;
    if (!segment.trigger || !segment.fromConversationId || !segment.briefFile || !started.briefPath) return false;
    if (!(await ports.readBriefMeta(sessionId, segment.briefFile).catch(() => null))) return false;
    const label = (await ports.listProfiles()).find((profile) => profile.id === started.profileId)?.label ?? started.profileId;
    const at = now.toISOString();
    const handoff: ContinuityHandoff = {
      id: done.handoffId, trigger: segment.trigger, fromConversationId: segment.fromConversationId, toConversationId: null,
      fromProfileId: null, toProfileId: started.profileId, toLabel: label,
      ...(segment.source ? { source: segment.source } : {}), ...(segment.confirm ? { confirm: segment.confirm } : {}),
      ...(started.permissionMode ? { permissionMode: started.permissionMode } : {}),
      stage: 'switching', briefFile: segment.briefFile, briefPath: started.briefPath, briefSource: segment.briefSource, briefNote: segment.briefNote, briefNoteCode: segment.briefNoteCode ?? null,
      interrupt: false, interruptedAt: null, startedAt: at, stageSince: at, sentAt: null, resent: 0,
      relaunch: true, guard: newLaunchGuard(),
    };
    const reason = t('continuity.handoff.exitedMarkedDone');
    record(session, 'handoff_failed', reason, now, done.handoffId);
    const after = await ports.firstMessage.afterExit(sessionId, newLaunchGuard());
    if (after.relaunch) {
      session.handoff = { ...handoff, guard: { ...newLaunchGuard(), relaunches: 1, tail: after.tail } };
      record(session, 'handoff_relaunched', t('continuity.handoff.relaunchedAfterUpdate', { label }), now, done.handoffId);
      notify(sessionId, t('continuity.push.earlierRelaunched', { label }), 'continuity.progress');
    } else {
      session.failedHandoff = failedRecord(handoff, reason, after.tail, now);
      notify(sessionId, t('continuity.push.earlierFailed', { label, reason }), 'continuity.needs_you');
    }
    return true;
  }

  // After the CLI taking over quit without taking over: the chain's next
  // profile nobody has tried in this handoff, started in the free tmux
  // with the same brief. Only for a handoff the app started itself; the
  // user's own choice of profile is theirs to change.
  async function nextAttempt(state: ContinuityState, sessionId: string, session: SessionState, handoff: ContinuityHandoff, now: Date): Promise<ContinuityHandoff | null> {
    if (handoff.trigger === 'manual') return null;
    const policy = effectivePolicy(state.defaults, session.override);
    if (policy.mode !== 'handoff') return null;
    const seen = await ports.readSession(sessionId);
    if (!seen || seen.running || seen.switching) return null;
    const tried = [...new Set([...(handoff.tried ?? []), handoff.toProfileId])];
    const left = { ...policy, chain: policy.chain.filter((profileId) => !tried.includes(profileId) && profileId !== handoff.fromProfileId) };
    const from = handoff.fromProfileId ? (await ports.listProfiles()).find((profile) => profile.id === handoff.fromProfileId) : undefined;
    const target = await pickTarget(state, left, { ...seen, profileId: handoff.fromProfileId, accountId: from?.accountId ?? null }, now);
    if (!target) return null;
    const at = now.toISOString();
    return {
      ...handoff, toProfileId: target.id, toLabel: target.label, tried, relaunch: true,
      stage: 'switching', stageSince: at, sentAt: null, resent: 0, toConversationId: null, deliveredAt: null, segmentMarked: false,
      switchBlocked: null, guard: newLaunchGuard(),
    };
  }

  function failedRecord(handoff: ContinuityHandoff, reason: string, tail: string | null, now: Date): FailedHandoff {
    return {
      handoffId: handoff.id, at: now.toISOString(), reason, tail,
      fromConversationId: handoff.fromConversationId, fromProfileId: handoff.fromProfileId,
      toProfileId: handoff.toProfileId, toLabel: handoff.toLabel,
      briefFile: handoff.briefFile, briefPath: handoff.briefPath, briefSource: handoff.briefSource, briefNote: handoff.briefNote, briefNoteCode: handoff.briefNoteCode ?? null,
      ...(handoff.source ? { source: handoff.source } : {}),
      ...(handoff.confirm ? { confirm: handoff.confirm } : {}),
      ...(handoff.permissionMode ? { permissionMode: handoff.permissionMode } : {}),
    };
  }

  async function advanceAll(state: ContinuityState): Promise<boolean> {
    let changed = false;
    for (const [id, session] of Object.entries(state.sessions)) {
      const handoff = session.handoff;
      if (!handoff) continue;
      const now = ports.now();
      let outcome: Awaited<ReturnType<typeof advanceHandoff>>;
      try {
        outcome = await advanceHandoff(contextOf(state, id, session, now), id, handoff);
      } catch (err) {
        console.error(`[continuity] handoff for session ${id} failed`, err);
        outcome = { kind: 'failed', reason: (err as Error).message };
      }
      if (outcome.kind === 'continue') {
        if (JSON.stringify(outcome.handoff) === JSON.stringify(handoff)) continue;
        session.handoff = outcome.handoff;
      } else if (outcome.kind === 'done') {
        session.handoff = null;
        record(session, 'handoff_done', handoff.toLabel, now, handoff.id);
      } else {
        record(session, 'handoff_failed', outcome.reason, now, handoff.id);
        // The CLI taking over never took over and the tmux is free: an
        // automatic handoff goes on to the chain's next profile (ADR 0030).
        const next = outcome.bare ? await nextAttempt(state, id, session, handoff, now) : null;
        if (next) {
          session.handoff = next;
          record(session, 'handoff_relaunched', `→ ${next.toLabel}`, now, handoff.id);
          notify(id, t('continuity.push.nextTarget', { label: handoff.toLabel, reason: outcome.reason, next: next.toLabel }), 'continuity.progress');
          changed = true;
          continue;
        }
        session.handoff = null;
        // Once its brief is written, it can be started again with it.
        session.failedHandoff = handoff.briefSource !== null ? failedRecord(handoff, outcome.reason, outcome.tail ?? null, now) : null;
        // The screen's last lines say what happened; a few go with the notice.
        const tail = outcome.tail ? `\n${outcome.tail.split('\n').slice(-4).join('\n')}` : '';
        notify(id, `${t('continuity.push.handoffFailed', { label: handoff.toLabel, reason: outcome.reason })}${tail}`, 'continuity.needs_you');
        if (handoff.trigger === 'limit_hit') {
          // Wait for the reset instead: the next scan plans the hit again.
          session.noHandoffFor = handoff.fromConversationId;
          session.lastHit = null;
        }
      }
      changed = true;
    }
    return changed;
  }

  return { pickTarget, start, contextOf, recoverLost, advanceAll };
}
