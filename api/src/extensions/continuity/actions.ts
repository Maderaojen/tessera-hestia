import type { oneAtATime } from '../../contract/oneAtATime.js';
import {
  handoffStartedDetail,
  type ContinuityDefaults, type ContinuityOverride, type RelaunchHandoffRequest, type ResumeLimitHitRequest, type SessionContinuityResponse,
  type StartHandoffRequest, type UnhandledLimitHit,
} from '../../contract/continuity.js';
import type { ErrorCode } from '../../contract/errors.js';
import { newLaunchGuard } from '../../contract/launch-guard.js';
import { t } from '../../i18n/index.js';
import { confirmHandoff, interruptNow } from './handoff.js';
import type { HandoffDriver, HandoffTarget } from './handoff-driver.js';
import type { Notify } from './notify.js';
import { effectivePolicy, planForUserResume } from './policy.js';
import type { ContinuityPorts } from './ports.js';
import { emptySession, record, sessionOf, type ContinuityState, type ContinuityStore, type SessionState } from './state.js';

// What a person (or an LLM through the hestia command) asks of continuity,
// and what each session's continuity looks like to them.

export type ContinuityRefusal = { ok: false; status: 400 | 404 | 409; code: ErrorCode; message: string; params?: Record<string, string> };
export type ContinuityResult = { ok: true; view: SessionContinuityResponse } | ContinuityRefusal;

export type ContinuityActions = {
  getDefaults(): Promise<ContinuityDefaults>;
  setDefaults(patch: Partial<ContinuityDefaults>): Promise<ContinuityDefaults>;
  getSession(sessionId: string): Promise<SessionContinuityResponse>;
  // null clears a field back to the default.
  setSession(sessionId: string, patch: { [K in keyof ContinuityOverride]?: ContinuityOverride[K] | null }): Promise<SessionContinuityResponse>;
  cancelPending(sessionId: string): Promise<SessionContinuityResponse>;
  startHandoff(sessionId: string, request: StartHandoffRequest): Promise<ContinuityResult>;
  // The switch waiting for a reply that can't be interrupted safely: end
  // the CLI being left now (its pane reset) and switch.
  forceHandoffSwitch(sessionId: string): Promise<ContinuityResult>;
  // While a handoff waits for the turn to end: stop the reply instead.
  interruptHandoff(sessionId: string): Promise<ContinuityResult>;
  // While the CLI being left writes its brief (or is waited on to): don't
  // wait for it, the app writes the brief.
  skipHandoffBrief(sessionId: string): Promise<ContinuityResult>;
  confirmHandoff(sessionId: string): Promise<ContinuityResult>;
  // The CLI taking over has reported back: the user is done with the
  // handoff without telling it anything (nothing is sent).
  dismissHandoff(sessionId: string): Promise<ContinuityResult>;
  cancelHandoff(sessionId: string): Promise<SessionContinuityResponse>;
  // A handoff whose CLI never took over: start its profile (or another)
  // in the tmux again with the same brief (ADR 0030).
  relaunchHandoff(sessionId: string, request: RelaunchHandoffRequest): Promise<ContinuityResult>;
  // Forget that failed handoff (the user dealt with it).
  dismissFailedHandoff(sessionId: string): Promise<SessionContinuityResponse>;
  // The user, in the conversation: carry on from the unhandled hit this
  // once, or (`always`) from now on as well.
  resumeLimitHit(sessionId: string, request: ResumeLimitHitRequest): Promise<ContinuityResult>;
};

export type ContinuityActionsDeps = {
  ports: ContinuityPorts;
  store: ContinuityStore;
  notify: Notify;
  handoffs: HandoffDriver;
  // The engine's one-at-a-time queue: every edit reads, changes and saves the one file.
  serial: ReturnType<typeof oneAtATime>;
  // Sets the timer again after a carry-on was added or taken away.
  arm(): Promise<void>;
};

export function createContinuityActions({ ports, store, notify, handoffs, serial, arm }: ContinuityActionsDeps): ContinuityActions {
  async function view(state: ContinuityState, sessionId: string): Promise<SessionContinuityResponse> {
    const session = state.sessions[sessionId] ?? emptySession();
    const unhandled = await unhandledNow(sessionId, session);
    return {
      effective: effectivePolicy(state.defaults, session.override),
      override: structuredClone(session.override),
      pending: session.pending,
      handoff: session.handoff,
      history: [...session.history],
      selfBrief: await selfBrief(sessionId),
      failedHandoff: session.failedHandoff,
      unhandledHit: unhandled ? structuredClone(unhandled) : null,
    };
  }

  // The hit on offer, while the CLI is running that conversation and it
  // still ends on that very hit, with nothing under way.
  async function unhandledNow(sessionId: string, session: SessionState): Promise<UnhandledLimitHit | null> {
    const offered = session.unhandled;
    if (!offered || session.pending || session.handoff) return null;
    const seen = await ports.readSession(sessionId).catch(() => null);
    if (!seen?.running || seen.conversationId !== offered.conversationId) return null;
    const found = await ports.readLimitHit(sessionId).catch(() => null);
    return found?.conversationId === offered.conversationId && found.hit.at === offered.hit.at ? offered : null;
  }

  // Whether the conversation running now ends on a usage limit that hasn't
  // reset: its CLI can't answer, so it can't write a brief.
  async function limitedNow(sessionId: string, conversationId: string, now: Date): Promise<boolean> {
    const hit = await ports.readLimitHit(sessionId).catch(() => null);
    return hit?.conversationId === conversationId && !(hit.hit.resetsAt && Date.parse(hit.hit.resetsAt) <= now.getTime());
  }

  async function selfBrief(sessionId: string): Promise<NonNullable<SessionContinuityResponse['selfBrief']>> {
    const seen = await ports.readSession(sessionId).catch(() => null);
    if (!seen?.running || seen.conversationId === null) return { available: false, reason: 'cli_not_running' };
    if (await limitedNow(sessionId, seen.conversationId, ports.now())) return { available: false, reason: 'limit_hit' };
    return { available: true, reason: null };
  }

  function edit(sessionId: string, change: (session: SessionState, state: ContinuityState) => void): Promise<SessionContinuityResponse> {
    return serial(async () => {
      const state = await store.load();
      change(sessionOf(state, sessionId), state);
      await store.save(state);
      await arm();
      return await view(state, sessionId);
    });
  }

  const refuse = (status: 400 | 404 | 409, code: ErrorCode, message: string, params?: Record<string, string>): ContinuityRefusal => (
    { ok: false, status, code, message, ...(params ? { params } : {}) }
  );

  return {
    async getDefaults() {
      return structuredClone((await store.load()).defaults);
    },
    setDefaults(patch) {
      return serial(async () => {
        const state = await store.load();
        state.defaults = { ...state.defaults, ...patch };
        await store.save(state);
        return structuredClone(state.defaults);
      });
    },
    async getSession(sessionId) {
      return view(await store.load(), sessionId);
    },
    setSession(sessionId, patch) {
      return edit(sessionId, (session) => {
        const override: Record<string, unknown> = { ...session.override };
        for (const [key, value] of Object.entries(patch)) {
          if (value === null || value === undefined) delete override[key];
          else override[key] = value;
        }
        session.override = override as ContinuityOverride;
      });
    },
    cancelPending(sessionId) {
      return edit(sessionId, (session) => {
        if (!session.pending) return;
        // Still the conversation's last word: offered again, for the user
        // to change their mind.
        session.unhandled = { conversationId: session.pending.conversationId, hit: session.pending.hit, reason: 'cancelled' };
        session.pending = null;
        record(session, 'cancelled', null, ports.now());
      });
    },
    startHandoff(sessionId, request) {
      return serial(async (): Promise<ContinuityResult> => {
        const state = await store.load();
        const seen = await ports.readSession(sessionId);
        if (!seen) return refuse(404, 'not_found', 'not found');
        if (!seen.running || seen.conversationId === null) return refuse(409, 'no_running_cli', 'no running CLI to hand off', { status: seen.running ? 'starting' : 'not_running' });
        if (state.sessions[sessionId]?.handoff || seen.switching) return refuse(409, 'handoff_in_progress', 'a handoff or relaunch is already in progress');
        const session = sessionOf(state, sessionId);
        const policy = effectivePolicy(state.defaults, session.override);
        const now = ports.now();
        let target: HandoffTarget | null;
        if (request.toProfileId) {
          const profile = (await ports.listProfiles()).find((p) => p.id === request.toProfileId);
          if (!profile) return refuse(400, 'launch_profile_unavailable', 'launch profile unavailable; refresh the launch options');
          if (profile.id === seen.profileId) return refuse(400, 'invalid_request', 'that is the profile already running');
          target = { id: profile.id, label: profile.label };
        } else {
          target = await handoffs.pickTarget(state, policy, seen, now);
          if (!target) return refuse(409, 'no_handoff_target', 'no profile in the chain can take over now');
        }
        // A conversation that ends on a limit hit can't answer any more: the
        // handoff is a limit hit's, and the app writes the brief at once.
        // (One whose limit has reset since can write its own again.)
        const limited = await limitedNow(sessionId, seen.conversationId, now);
        const choices = {
          ...(request.briefBy ? { source: request.briefBy === 'incoming' ? 'incoming' as const : 'self_then_mechanical' as const } : {}),
          ...(request.afterReport ? { confirm: request.afterReport === 'wait' ? 'ask' as const : 'auto' as const } : {}),
          ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
        };
        await handoffs.start(state, sessionId, session, { ...seen, conversationId: seen.conversationId }, limited ? 'limit_hit' : 'manual', target, now, !!request.interrupt, choices);
        notify(sessionId, t(limited ? 'continuity.push.outHandoff' : 'continuity.push.handoffStarted', { label: target.label }), 'continuity.progress');
        await store.save(state);
        return { ok: true, view: await view(state, sessionId) };
      });
    },
    confirmHandoff(sessionId) {
      return serial(async (): Promise<ContinuityResult> => {
        const state = await store.load();
        const session = state.sessions[sessionId];
        const handoff = session?.handoff;
        if (!session || handoff?.stage !== 'awaiting_confirmation') return refuse(409, 'handoff_not_awaiting', 'no handoff is waiting for confirmation');
        const now = ports.now();
        const sent = await confirmHandoff(handoffs.contextOf(state, sessionId, session, now), sessionId);
        if (!sent.ok) return refuse(409, 'handoff_send_failed', `could not send the go-ahead: ${sent.reason}`, { reason: sent.reason });
        session.handoff = null;
        record(session, 'handoff_done', handoff.toLabel, now, handoff.id);
        await store.save(state);
        return { ok: true, view: await view(state, sessionId) };
      });
    },
    dismissHandoff(sessionId) {
      return serial(async (): Promise<ContinuityResult> => {
        const state = await store.load();
        const session = state.sessions[sessionId];
        const handoff = session?.handoff;
        if (!session || handoff?.stage !== 'awaiting_confirmation') return refuse(409, 'handoff_not_awaiting', 'no handoff has reported back');
        session.handoff = null;
        // Like a go-ahead's: who took it over (the history shows 交接完成：X).
        record(session, 'handoff_done', handoff.toLabel, ports.now(), handoff.id);
        await store.save(state);
        return { ok: true, view: await view(state, sessionId) };
      });
    },
    cancelHandoff(sessionId) {
      return edit(sessionId, (session) => {
        if (!session.handoff) return;
        record(session, 'handoff_cancelled', session.handoff.stage, ports.now(), session.handoff.id);
        session.handoff = null;
      });
    },
    skipHandoffBrief(sessionId) {
      return serial(async (): Promise<ContinuityResult> => {
        const state = await store.load();
        const session = state.sessions[sessionId];
        if (session?.handoff?.stage !== 'writing_brief') return refuse(409, 'handoff_not_awaiting', 'no handoff is waiting for its brief');
        session.handoff = { ...session.handoff, skipBrief: true };
        await store.save(state);
        return { ok: true, view: await view(state, sessionId) };
      });
    },
    forceHandoffSwitch(sessionId) {
      return serial(async (): Promise<ContinuityResult> => {
        const state = await store.load();
        const session = state.sessions[sessionId];
        const handoff = session?.handoff;
        if (!session || handoff?.stage !== 'switching' || handoff.sentAt || !handoff.switchBlocked) {
          return refuse(409, 'handoff_not_awaiting', 'no handoff is waiting to switch');
        }
        const current = await ports.readSession(sessionId);
        if (!current?.running || current.switching || current.conversationId !== handoff.fromConversationId) {
          return refuse(409, 'handoff_force_failed', 'the tmux moved to another conversation, or is switching, before the handoff');
        }
        const now = ports.now();
        const result = await ports.switchProfile(sessionId, handoff.toProfileId, {
          force: true, expectedConversationId: handoff.fromConversationId,
          ...(handoff.permissionMode ? { permissionMode: handoff.permissionMode } : {}),
        });
        if (!result.ok) return refuse(409, 'handoff_force_failed', `could not end the CLI being left: ${result.reason}`, { reason: result.reason });
        record(session, 'handoff_forced', handoff.toLabel, now, handoff.id);
        session.handoff = { ...handoff, sentAt: now.toISOString(), switchBlocked: null };
        await store.save(state);
        return { ok: true, view: await view(state, sessionId) };
      });
    },
    interruptHandoff(sessionId) {
      return serial(async (): Promise<ContinuityResult> => {
        const state = await store.load();
        const session = state.sessions[sessionId];
        if (session?.handoff?.stage !== 'writing_brief') return refuse(409, 'handoff_not_awaiting', 'no handoff is waiting for the turn to end');
        session.handoff = interruptNow(session.handoff);
        await store.save(state);
        return { ok: true, view: await view(state, sessionId) };
      });
    },
    relaunchHandoff(sessionId, request) {
      return serial(async (): Promise<ContinuityResult> => {
        const state = await store.load();
        const session = state.sessions[sessionId];
        const failed = session?.failedHandoff;
        if (!session || !failed) return refuse(409, 'handoff_not_retryable', 'no handoff of this session failed to take over');
        if (request.briefFile !== failed.briefFile && request.briefFile !== failed.briefPath) {
          return refuse(400, 'invalid_request', 'that is not the failed handoff\'s brief');
        }
        const seen = await ports.readSession(sessionId);
        if (!seen) return refuse(404, 'not_found', 'not found');
        if (session.handoff || seen.switching) return refuse(409, 'handoff_in_progress', 'a handoff or relaunch is already in progress');
        const profile = (await ports.listProfiles()).find((candidate) => candidate.id === (request.toProfileId ?? failed.toProfileId));
        if (!profile) return refuse(400, 'launch_profile_unavailable', 'launch profile unavailable; refresh the launch options');
        if (!(await ports.readBriefMeta(sessionId, failed.briefFile).catch(() => null))) return refuse(409, 'handoff_brief_missing', 'the brief is no longer there');
        const now = ports.now();
        const at = now.toISOString();
        // A CLI still running (the one that got stuck) is ended by the
        // switch, as any handoff's; a free tmux just gets the profile.
        const running = seen.running && seen.conversationId !== null;
        const permissionMode = request.permissionMode ?? failed.permissionMode;
        session.handoff = {
          id: failed.handoffId, trigger: 'manual',
          fromConversationId: running ? seen.conversationId! : failed.fromConversationId, toConversationId: null,
          fromProfileId: running ? seen.profileId : failed.fromProfileId, toProfileId: profile.id, toLabel: profile.label,
          ...(failed.source ? { source: failed.source } : {}),
          ...(failed.confirm ? { confirm: failed.confirm } : {}),
          ...(permissionMode ? { permissionMode } : {}),
          stage: 'switching', briefFile: failed.briefFile, briefPath: failed.briefPath, briefSource: failed.briefSource, briefNote: failed.briefNote, briefNoteCode: failed.briefNoteCode ?? null,
          interrupt: false, interruptedAt: null, startedAt: at, stageSince: at, sentAt: null, resent: 0,
          relaunch: !running, guard: newLaunchGuard(),
        };
        session.failedHandoff = null;
        record(session, 'handoff_started', handoffStartedDetail('relaunch', profile.label), now, failed.handoffId);
        notify(sessionId, t('continuity.push.restartHandoff', { label: profile.label }), 'continuity.progress');
        await store.save(state);
        return { ok: true, view: await view(state, sessionId) };
      });
    },
    dismissFailedHandoff(sessionId) {
      return edit(sessionId, (session) => {
        session.failedHandoff = null;
      });
    },
    resumeLimitHit(sessionId, request) {
      return serial(async (): Promise<ContinuityResult> => {
        const state = await store.load();
        const session = sessionOf(state, sessionId);
        // Asked already (another device, a second tap): the one carry-on stands.
        if (session.pending?.by === 'user' && !request.always) return { ok: true, view: await view(state, sessionId) };
        const offered = await unhandledNow(sessionId, session);
        if (!offered && !session.pending) return refuse(409, 'no_limit_hit', 'the conversation does not end on a usage limit nothing carries on from');
        const hit = offered?.hit ?? session.pending!.hit;
        const conversationId = offered?.conversationId ?? session.pending!.conversationId;
        const now = ports.now();
        const plan = planForUserResume(effectivePolicy(state.defaults, session.override), hit, now);
        if (plan.kind === 'no_reset_time') return refuse(409, 'limit_reset_unknown', 'the CLI did not say when its limit resets');
        if (request.always) {
          if (state.defaults.mode === 'off') state.defaults = { ...state.defaults, mode: 'wait_resume' };
          if (session.override.mode === 'off') {
            const override = { ...session.override };
            delete override.mode;
            session.override = override;
          }
        }
        if (!session.pending) {
          session.pending = { conversationId, hit, wakeAt: plan.wakeAt, postponed: 0, by: 'user' };
          session.unhandled = null;
          record(session, 'scheduled', plan.wakeAt, now);
        }
        await store.save(state);
        await arm();
        return { ok: true, view: await view(state, sessionId) };
      });
    },
  };
}
