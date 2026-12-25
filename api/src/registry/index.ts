import { randomUUID } from 'node:crypto';
import { SESSION_PREFIX, TMUX_SOCKET } from '../config.js';
import { UUID_SHAPE } from '../records/ids.js';
import { isTrashed, type ConversationSegment, type LaunchProfileSnapshot, type ManagedSession, type Provider, type UntakenSends, activeTurnPhase, findActiveConversation, inTransition, isReplying } from '../records/types.js';
import type { SessionEndedBy } from '../contract/sessions.js';
import { getRuntimeDriver, runtimeForProvider, type RuntimeId } from '../runtimes/index.js';
import { continueDecision, offered } from '../runtimes/lifecycle-offers.js';
import { resumableRuntime } from '../runtimes/resume.js';
import { lifecycleTransition } from './lifecycle.js';
import { emptyActiveMirror, newSegment } from './segments.js';
import * as store from './store.js';
// Process-local dispatch ownership for every CLI transition (launch, clear
// or switch, resume): from the durable claim until the request has
// finished sending its one command, the poller must not judge the attempt.
// Launch cancellation and observation also own it through their resolution.
// Lost on restart by design — the poller then takes over from the durable
// state (docs/decisions/0010-runtime-transition-convergence.md).
type TransitionKind = 'launch' | 'clear';
const transitionOwners = new Set<string>();
const ownerKey = (kind: TransitionKind, id: string, attemptKey: string): string => `${kind}:${id}:${attemptKey}`;

// Takes a transition's in-process ownership for as long as its claim is
// being written: a write that fails gives the ownership back, since the
// claim never existed.
async function claimed<R>(key: string, write: Promise<R>): Promise<R> {
  try {
    return await write;
  } catch (error) {
    transitionOwners.delete(key);
    throw error;
  }
}

/** The tmux session a managed session with this id runs in. */
export function tmuxNameFor(id: string): string {
  return `${SESSION_PREFIX}${id}`;
}

// Records a new managed session, with no CLI yet. Its tmux must already
// exist (services/sessions.ts creates it first).
export async function createSession(cwd: string, projectId: string, sessionNumber = 1, id: string = randomUUID()): Promise<ManagedSession> {
  const session: ManagedSession = {
    id,
    tmuxName: tmuxNameFor(id),
    tmuxSocket: TMUX_SOCKET,
    cwd,
    projectId,
    alias: null,
    sessionNumber,
    createdAt: new Date().toISOString(),
    provider: null,
    providerSessionId: null,
    providerSessionFile: null,
    providerLaunchedAt: null,
    status: 'idle',
    turnPhase: 'idle',
    lastUserMessageAt: null,
    lastUserMessageText: null,
    deliveryUnconfirmedText: null,
    lastError: null,
    pendingInteraction: null,
    turns: [],
    turnsSourceFile: null,
    launchProfile: null,
    activeConversationId: null,
    conversations: [],
    launchPending: null,
    resumePending: null,
    clearPending: null,
  };
  await store.commit(id, () => ({ next: session, result: undefined }));
  return session;
}

/**
 * Records a session for a conversation begun in a tmux outside Hestia
 * (external-tmux/): ended, with that conversation as its active one, so
 * the ordinary continue (transitions.continueConversation) opens its tmux on
 * this install's server and resumes it — and if that fails, the session
 * stays as any ended one does, ready to continue later. The turns already
 * made in the terminal come in as its history (`turns`, read from the
 * transcript); later ones are imported as usual (transcriptTurnOffset 0).
 * No tmux exists for it yet.
 */
export async function createAdoptedSession(input: {
  id?: string;
  cwd: string;
  projectId: string;
  sessionNumber: number;
  provider: Provider;
  runtimeId: RuntimeId;
  launchProfile: LaunchProfileSnapshot;
  providerSessionId: string;
  transcriptFile: string;
  turns: ConversationSegment['turns'];
  adoptedFrom: NonNullable<ManagedSession['adoptedFrom']>;
}): Promise<ManagedSession> {
  const id = input.id ?? randomUUID();
  const now = new Date().toISOString();
  const conversationId = randomUUID();
  const lastUser = input.turns.at(-1)?.user;
  const segment: ConversationSegment = {
    ...newSegment([], {
      id: conversationId,
      provider: input.provider,
      runtimeId: input.runtimeId,
      launchProfile: structuredClone(input.launchProfile),
      providerSessionId: input.providerSessionId,
      startedAt: now,
      startReason: 'adopted',
      transcriptTurnOffset: 0,
    }),
    transcript: { state: 'resolved', file: input.transcriptFile, identity: 'pinned_id' },
    turns: input.turns,
    lastUserMessageAt: lastUser?.at ?? null,
    lastUserMessageText: lastUser?.text ?? null,
  };
  const session: ManagedSession = {
    id,
    tmuxName: tmuxNameFor(id),
    tmuxSocket: TMUX_SOCKET,
    adoptedFrom: { ...input.adoptedFrom },
    cwd: input.cwd,
    projectId: input.projectId,
    alias: null,
    sessionNumber: input.sessionNumber,
    createdAt: now,
    provider: input.provider,
    runtimeId: input.runtimeId,
    providerSessionId: input.providerSessionId,
    providerSessionFile: input.transcriptFile,
    providerLaunchedAt: now,
    status: 'dead',
    turnPhase: 'idle',
    lastUserMessageAt: segment.lastUserMessageAt,
    lastUserMessageText: segment.lastUserMessageText,
    deliveryUnconfirmedText: null,
    lastError: null,
    pendingInteraction: null,
    turns: input.turns,
    turnsSourceFile: input.transcriptFile,
    launchProfile: structuredClone(input.launchProfile),
    activeConversationId: conversationId,
    conversations: [segment],
    launchPending: null,
    resumePending: null,
    clearPending: null,
  };
  await store.commit(id, () => ({ next: session, result: undefined }));
  return session;
}

// Every reader outside the trash sees live sessions only: a trashed record
// (isTrashed) is as good as deleted for routes, polling, transitions,
// continuity, search and the event streams. The trash itself, and the few
// places that need every record, use getSessionRecord / listAllSessions.

export async function getSession(id: string): Promise<ManagedSession | undefined> {
  const session = await store.get(id);
  return session && !isTrashed(session) ? session : undefined;
}

export async function getConversation(sessionId: string, conversationId: string): Promise<ConversationSegment | undefined> {
  return (await getSession(sessionId))?.conversations?.find((conversation) => conversation.id === conversationId);
}

export async function listSessions(): Promise<ManagedSession[]> {
  return (await store.list()).filter((session) => !isTrashed(session));
}

/** The record whether or not it is in the trash. */
export async function getSessionRecord(id: string): Promise<ManagedSession | undefined> {
  return store.get(id);
}

/**
 * The tmux server a tmux name belongs on (multiplexer/tmux/run.ts SocketLookup): its
 * record's (null: the default server), or TMUX_SOCKET when no record has
 * the name yet — a session being opened now goes on this install's own.
 */
export async function tmuxSocketFor(tmuxName: string): Promise<string | null> {
  const session = (await store.list()).find((candidate) => candidate.tmuxName === tmuxName);
  return session ? (session.tmuxSocket ?? null) : TMUX_SOCKET;
}

/** Every record, trashed ones included. */
export async function listAllSessions(): Promise<ManagedSession[]> {
  return store.list();
}

export async function listTrashedSessions(): Promise<ManagedSession[]> {
  return (await store.list()).filter(isTrashed);
}

export async function updateSession(
  id: string,
  patch: Partial<ManagedSession>,
): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    const next = { ...current, ...patch };
    return { next, result: next };
  });
}

function clearOwnerKey(id: string, attemptId: string): string {
  return ownerKey('clear', id, attemptId);
}

export function ownsClearAttemptLocally(id: string, attemptId: string): boolean {
  return transitionOwners.has(clearOwnerKey(id, attemptId));
}

export function releaseClearAttempt(id: string, attemptId: string): void {
  transitionOwners.delete(clearOwnerKey(id, attemptId));
}

export async function beginPendingClear(
  id: string,
  attempt: NonNullable<ManagedSession['clearPending']>,
  options: { unlessReplying?: boolean } = {},
): Promise<ManagedSession | null | undefined> {
  const key = clearOwnerKey(id, attempt.attemptId);
  return claimed(key, store.commit(id, (current) => {
    if (!current || isTrashed(current)) return { result: undefined };
    // A message sent while the move was being got ready: its reply is not cut off.
    if (options.unlessReplying && isReplying(activeTurnPhase(current))) return { result: null };
    if (
      current.provider === null || current.status === 'dead' || inTransition(current)
      || current.activeConversationId !== attempt.conversationId
    ) return { result: null };
    const active = current.conversations?.find((conversation) => conversation.id === attempt.conversationId);
    // The CLI being left; a handoff launches another one (attempt.provider).
    const expectedProvider = attempt.exitProvider ?? attempt.provider ?? 'claude';
    if (!active || active.provider !== expectedProvider || active.endedAt || !active.launchProfile || active.launchProfile.provider !== expectedProvider) return { result: null };
    const next = { ...current, ...lifecycleTransition(current, 'launching'), lastError: null, clearPending: {
      ...structuredClone(attempt), operation: 'clear' as const, newConversationId: attempt.newConversationId ?? randomUUID(),
    } };
    transitionOwners.add(key);
    return { next, result: next };
  }));
}

// Claims a switch to an earlier Claude conversation in this tmux (see
// PendingClearAttempt). Rechecked here, under the same claim as a
// /clear, so two confirmations can't race each other or a launch.
export async function beginConversationSwitch(
  id: string,
  attempt: NonNullable<ManagedSession['clearPending']> & { targetConversationId: string },
  options: { restart?: boolean } = {},
): Promise<ManagedSession | null | undefined> {
  const key = clearOwnerKey(id, attempt.attemptId);
  return claimed(key, store.commit(id, (current) => {
    if (!current || isTrashed(current)) return { result: undefined };
    const target = current.conversations?.find((conversation) => conversation.id === attempt.targetConversationId);
    // Rechecked by the very rule that offered it (runtimes/lifecycle-offers.ts):
    // nothing else under way, the conversation continuable, and running only
    // for a restart (services/transitions.ts restartCliForFullState).
    if (!target || !offered(continueDecision(current, target, options))) return { result: null };
    const next = { ...current, ...lifecycleTransition(current, 'launching'), lastError: null, clearPending: { ...structuredClone(attempt), operation: 'conversation_switch' as const } };
    transitionOwners.add(key);
    return { next, result: next };
  }));
}

// A switch or a /clear waiting on the old CLI's exit:
// waiting_exit → awaiting_force (exit timed out / can't be requested), or
// awaiting_force → waiting_exit (the user allowed the forced pane reset;
// the fresh shell is then picked up exactly like a normal exit).
export async function setPendingExitPhase(
  id: string,
  attemptId: string,
  from: 'waiting_exit' | 'awaiting_force',
  to: 'waiting_exit' | 'awaiting_force',
): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    const attempt = current?.clearPending;
    if (!current || !attempt || attempt.attemptId !== attemptId || attempt.phase !== from) return { result: undefined };
    const next = {
      ...current,
      clearPending: { ...attempt, phase: to, ...(to === 'waiting_exit' ? { exitRequestedAt: new Date().toISOString() } : {}) },
    };
    return { next, result: next };
  });
}

export async function beginPendingClearLaunch(id: string, attemptId: string): Promise<ManagedSession | undefined> {
  const key = clearOwnerKey(id, attemptId);
  return claimed(key, store.commit(id, (current) => {
    // awaiting_force too: the user may have exited the old CLI by hand while
    // the force prompt was up — a dead pane is a dead pane either way.
    if (
      !current || current.clearPending?.attemptId !== attemptId
      || (current.clearPending.phase !== 'waiting_exit' && current.clearPending.phase !== 'awaiting_force')
    ) return { result: undefined };
    const next = {
      ...current,
      clearPending: { ...current.clearPending, phase: 'launching' as const, delivery: 'launch_uncertain' as const, launchStartedAt: new Date().toISOString() },
    };
    transitionOwners.add(key);
    return { next, result: next };
  }));
}

export async function notePendingClearDelivery(
  id: string,
  attemptId: string,
  delivery: 'exit_uncertain' | 'launch_uncertain' | 'confirmed',
  lastError: string | null = null,
): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current || current.clearPending?.attemptId !== attemptId) return { result: undefined };
    if (delivery === 'launch_uncertain' && current.clearPending.phase !== 'launching') return { result: undefined };
    if (delivery === 'exit_uncertain' && current.clearPending.phase !== 'waiting_exit') return { result: undefined };
    const next: ManagedSession = {
      ...current,
      lastError,
      clearPending: { ...current.clearPending, delivery },
    };
    return { next, result: next };
  });
}

export async function commitPendingClear(id: string, attemptId: string): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    const attempt = current?.clearPending;
    if (!current || !attempt || attempt.attemptId !== attemptId || attempt.phase !== 'launching') return { result: undefined };
    const next = attempt.targetConversationId
      ? committedConversationSwitch(current, attempt, attempt.targetConversationId)
      : committedClear(current, attempt);
    if (next) transitionOwners.delete(clearOwnerKey(id, attemptId));
    return { next, result: next };
  });
}

// What every commit of a CLI's start writes, whichever way it was started:
// nothing on its screen is known yet, its input box least of all (records
// cliOpening).
const cliJustStarted = { startupPrompt: null, inputBoxUnseen: true } as const;

function committedClear(current: ManagedSession, attempt: NonNullable<ManagedSession['clearPending']>): ManagedSession | undefined {
  const conversations = [...(current.conversations ?? [])];
  const active = conversations.find((conversation) => conversation.id === attempt.conversationId);
  if (!active || active.provider !== (attempt.exitProvider ?? attempt.provider ?? 'claude') || active.endedAt) return undefined;
  if (attempt.newConversationId && conversations.some((conversation) => conversation.id === attempt.newConversationId)) return undefined;
  const startedAt = attempt.launchStartedAt ?? new Date().toISOString();
  const now = new Date().toISOString();
  const handoff = !!attempt.launchProfile;
  const segment = newSegment(conversations, {
    id: attempt.newConversationId ?? randomUUID(),
    provider: attempt.provider ?? active.provider,
    runtimeId: attempt.runtimeId ?? active.runtimeId ?? active.launchProfile?.runtimeId ?? runtimeForProvider(active.provider!),
    launchProfile: attempt.launchProfile
      ? structuredClone(attempt.launchProfile)
      : active.launchProfile ? { ...structuredClone(active.launchProfile), runtimeId: attempt.runtimeId ?? active.launchProfile.runtimeId } : null,
    providerSessionId: attempt.newProviderSessionId,
    startedAt,
    startReason: handoff ? 'provider_switch' : 'clear',
    transcriptTurnOffset: 0,
  });
  return {
    ...current,
    provider: attempt.provider ?? active.provider,
    runtimeId: attempt.runtimeId ?? active.runtimeId ?? active.launchProfile?.runtimeId ?? runtimeForProvider(active.provider!),
    providerSessionId: attempt.newProviderSessionId,
    providerSessionFile: null,
    providerLaunchedAt: startedAt,
    launchProfile: segment.launchProfile,
    activeConversationId: segment.id,
    conversations: conversations.map((conversation) => conversation.id === active.id
      ? { ...conversation, endedAt: now, endReason: handoff ? 'provider_switch' as const : 'clear' as const }
      : conversation).concat(segment),
    clearPending: null,
    ...cliJustStarted,
    ...lifecycleTransition(current, 'ready'),
    lastError: null,
    ...emptyActiveMirror(),
  };
}

// A resumed CLI keeps writing the same transcript file (its runtime
// resumes in place), so the target is reopened as it was — its stored turns
// stay, and polling appends new ones after the last stored timestamp
// (selectNewTurns).
function committedConversationSwitch(
  current: ManagedSession,
  attempt: NonNullable<ManagedSession['clearPending']>,
  targetId: string,
): ManagedSession | undefined {
  const conversations = current.conversations ?? [];
  const target = conversations.find((conversation) => conversation.id === targetId);
  const runtime = target && resumableRuntime(target);
  if (!target?.provider || !runtime || !target.providerSessionId) return undefined;
  const now = new Date().toISOString();
  return {
    ...current,
    provider: target.provider,
    // The session binding follows the resumed segment; a runtime left over
    // from the CLI that just exited would mismatch the provider and silence
    // liveness checks for the resumed CLI.
    runtimeId: runtime.runtimeId,
    providerSessionId: target.providerSessionId,
    providerSessionFile: target.transcript.file,
    providerLaunchedAt: attempt.launchStartedAt ?? now,
    launchProfile: target.launchProfile ? structuredClone(target.launchProfile) : null,
    activeConversationId: target.id,
    conversations: conversations.map((conversation) => {
      if (conversation.id === target.id) {
        return { ...conversation, endedAt: null, endReason: null, pendingInteraction: null, deliveryUnconfirmedText: null };
      }
      if (conversation.id === attempt.conversationId && !conversation.endedAt) {
        return { ...conversation, endedAt: now, endReason: 'relaunch' as const };
      }
      return conversation;
    }),
    clearPending: null,
    ...cliJustStarted,
    ...lifecycleTransition(current, 'ready'),
    lastError: null,
    lastUserMessageAt: null,
    lastUserMessageText: null,
    deliveryUnconfirmedText: null,
    pendingInteraction: null,
    turns: target.turns,
    turnsSourceFile: target.transcript.file,
  };
}

export async function failPendingClear(
  id: string,
  attemptId: string,
  message: string | null,
  options: { exited: boolean; tmuxMissing?: boolean },
): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    const attempt = current?.clearPending;
    if (!current || !attempt || attempt.attemptId !== attemptId) return { result: undefined };
    transitionOwners.delete(clearOwnerKey(id, attemptId));
    if (!options.exited) {
      const restored = {
        ...current,
        ...(options.tmuxMissing
          ? lifecycleTransition(current, 'dead')
          : lifecycleTransition(current, attempt.previousStatus, attempt.previousTurnPhase)),
        clearPending: null,
        lastError: message,
      };
      return { next: restored, result: restored };
    }
    const now = new Date().toISOString();
    const next: ManagedSession = {
      ...current,
      conversations: (current.conversations ?? []).map((conversation) => conversation.id === attempt.conversationId
        ? { ...conversation, endedAt: now, endReason: attempt.targetConversationId ? 'relaunch' as const : attempt.launchProfile ? 'provider_switch' as const : 'clear' as const }
        : conversation),
      provider: null,
      providerSessionId: null,
      providerSessionFile: null,
      providerLaunchedAt: null,
      launchProfile: null,
      activeConversationId: null,
      clearPending: null,
      startupPrompt: null,
      ...lifecycleTransition(current, 'idle'),
      lastError: message,
      ...emptyActiveMirror(),
    };
    return { next, result: next };
  });
}

export function ownsLaunchAttemptLocally(id: string, providerLaunchedAt: string): boolean {
  return transitionOwners.has(ownerKey('launch', id, providerLaunchedAt));
}

export function releaseLaunchAttempt(id: string, providerLaunchedAt: string): void {
  transitionOwners.delete(ownerKey('launch', id, providerLaunchedAt));
}

// Cancellation and startup observation share ownership with dispatch. Claim
// against the latest committed attempt before touching the pane, and retain
// ownership through its commit/rollback. No new durable phase is needed: on
// restart the existing pending launch is resolved from actual pane liveness.
export async function claimPendingLaunch(id: string, providerLaunchedAt: string): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    const key = ownerKey('launch', id, providerLaunchedAt);
    if (!current || isTrashed(current) || current.status !== 'launching'
      || current.launchPending?.providerLaunchedAt !== providerLaunchedAt
      || transitionOwners.has(key)) return { result: undefined };
    transitionOwners.add(key);
    return { result: current };
  });
}

// Atomically reserves a provider launch before any CLI command is sent. This
// closes the read-then-write race between simultaneous launch requests. The
// caller owns the attempt until releaseLaunchAttempt; only then may the
// poller judge its startup.
export async function beginPendingLaunch(
  id: string,
  attempt: NonNullable<ManagedSession['launchPending']>,
): Promise<ManagedSession | null | undefined> {
  const key = ownerKey('launch', id, attempt.providerLaunchedAt);
  return claimed(key, store.commit(id, (current) => {
    if (!current || isTrashed(current)) return { result: undefined };
    if (current.status === 'dead' || current.provider !== null || (current.status === 'launching' && current.launchPending)) return { result: null };
    const next = { ...current, ...lifecycleTransition(current, 'launching'), lastError: null, launchPending: attempt };
    transitionOwners.add(key);
    return { next, result: next };
  }));
}

export async function commitConversationLaunch(
  id: string,
  input: { provider: Provider; runtimeId?: RuntimeId; providerSessionId: string | null; providerLaunchedAt: string; launchProfile: LaunchProfileSnapshot | null },
  expectedPendingLaunchAt?: string,
): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    if (expectedPendingLaunchAt && current.launchPending?.providerLaunchedAt !== expectedPendingLaunchAt) {
      // The route and restart-recovery poller may both observe the same CLI as
      // alive. Only the request that still owns the persisted claim may commit;
      // a duplicate resolver returns the already-committed state instead.
      return {
        result: current.provider === input.provider && current.providerLaunchedAt === expectedPendingLaunchAt
          ? current
          : undefined,
      };
    }
    const conversations = [...(current.conversations ?? [])];
    const active = findActiveConversation(current);
    // A branch line's CLI forked from another conversation: its transcript
    // may start with that one's turns, which the baseline skips.
    const forked = !!current.launchPending?.fork;
    const startReason = !active ? (forked ? 'fork' : 'launch') : active.provider !== input.provider ? 'provider_switch' : 'relaunch';
    const endedAt = new Date().toISOString();
    const closed = active
      ? conversations.map((conversation) => conversation.id === active.id
        ? { ...conversation, endedAt, endReason: startReason as 'provider_switch' | 'relaunch' }
        : conversation)
      : conversations;
    const conversationId = randomUUID();
    const segment = newSegment(conversations, {
      id: conversationId,
      provider: input.provider,
      runtimeId: input.runtimeId ?? input.launchProfile?.runtimeId ?? runtimeForProvider(input.provider),
      launchProfile: input.launchProfile ? structuredClone(input.launchProfile) : null,
      providerSessionId: input.providerSessionId,
      startedAt: input.providerLaunchedAt,
      startReason,
      // Set once the transcript is bound (sync/binding.ts establishTurnBaseline).
      transcriptTurnOffset: startReason === 'fork' ? null : 0,
    });
    // The name given at launch is the conversation's, and the tmux's while it has none of its own.
    const name = current.launchPending?.name;
    if (name) segment.name = name;
    const next: ManagedSession = {
      ...current,
      provider: input.provider,
      runtimeId: input.runtimeId ?? input.launchProfile?.runtimeId ?? runtimeForProvider(input.provider),
      providerSessionId: input.providerSessionId,
      providerSessionFile: null,
      providerLaunchedAt: input.providerLaunchedAt,
      launchProfile: input.launchProfile,
      launchPending: null,
      ...cliJustStarted,
      // A create-and-launch's session is a real one from here on: nothing
      // discards it any more (sync/draftLaunch.ts).
      draftLaunch: null,
      activeConversationId: conversationId,
      conversations: [...closed, segment],
      ...(name && !current.alias ? { alias: name } : {}),
      ...lifecycleTransition(current, 'ready'),
      ...emptyActiveMirror(),
      lastError: null,
    };
    return { next, result: next };
  });
}

type TypedChange = { expectedConversationId: string; previousProviderSessionId: string; providerSessionId: string; startedAt: string };

// /clear typed into the CLI itself (not the app's composer, which goes
// transitions.clearAndRelaunch): the same CLI goes on under a new session
// id of its own, so the conversation it was is over and a new one begins,
// as the app's clear has it (sync/typedClear.ts found the new id).
export async function commitTypedClear(id: string, input: TypedChange): Promise<ManagedSession | undefined> {
  return commitTypedChange(id, input, 'clear');
}

// /resume typed into the CLI itself (sync/typedResume.ts found it): the
// same CLI goes on in another conversation, so the one it was is over. A
// conversation this session already holds is reopened as it was (its turns
// stay, like the app's own switch); any other begins a new part whose
// transcript is read from its start, earlier turns included — they are this
// conversation's history, made before it came here.
export async function commitTypedResume(id: string, input: TypedChange): Promise<ManagedSession | undefined> {
  return commitTypedChange(id, input, 'cli_resume');
}

// Both: only when `expectedConversationId` is still the active one and
// holds `previousProviderSessionId` (a tick that raced another changes
// nothing), and no transition of the app's own is under way.
async function commitTypedChange(id: string, input: TypedChange, reason: 'clear' | 'cli_resume'): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    const conversations = [...(current.conversations ?? [])];
    const active = findActiveConversation(current);
    if (!active || active.id !== input.expectedConversationId || active.endedAt || active.providerSessionId !== input.previousProviderSessionId) return { result: undefined };
    if (inTransition(current) || (reason === 'cli_resume' && active.providerSessionId === input.providerSessionId)) return { result: undefined };
    const now = new Date().toISOString();
    const ended = (conversation: ConversationSegment) => conversation.id === active.id
      ? { ...conversation, endedAt: now, endReason: reason }
      : conversation;
    const held = reason === 'cli_resume'
      ? conversations.find((conversation) => conversation.id !== active.id && conversation.providerSessionId === input.providerSessionId && conversation.provider === active.provider)
      : undefined;
    if (held) {
      const next: ManagedSession = {
        ...current,
        providerSessionId: input.providerSessionId,
        providerSessionFile: held.transcript.file,
        providerLaunchedAt: input.startedAt,
        launchProfile: held.launchProfile ? structuredClone(held.launchProfile) : current.launchProfile,
        activeConversationId: held.id,
        conversations: conversations.map((conversation) => conversation.id === held.id
          ? { ...conversation, endedAt: null, endReason: null, pendingInteraction: null, deliveryUnconfirmedText: null }
          : ended(conversation)),
        ...emptyActiveMirror(),
        turns: held.turns,
        turnsSourceFile: held.transcript.file,
      };
      return { next, result: next };
    }
    const segment = newSegment(conversations, {
      id: randomUUID(),
      provider: active.provider,
      runtimeId: active.runtimeId ?? active.launchProfile?.runtimeId ?? runtimeForProvider(active.provider!),
      launchProfile: active.launchProfile ? structuredClone(active.launchProfile) : null,
      providerSessionId: input.providerSessionId,
      startedAt: input.startedAt,
      startReason: reason,
      transcriptTurnOffset: 0,
    });
    const next: ManagedSession = {
      ...current,
      providerSessionId: input.providerSessionId,
      providerSessionFile: null,
      providerLaunchedAt: input.startedAt,
      activeConversationId: segment.id,
      conversations: conversations.map(ended).concat(segment),
      ...emptyActiveMirror(),
    };
    return { next, result: next };
  });
}

// Reattaches a pre-conversation-model runtime only after liveness has been
// positively verified. The migrated legacy segment remains untouched; its
// old turns are never copied into this new, initially empty runtime segment.
export async function attachRuntimeRecoveryConversation(id: string): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current || !current.provider || current.activeConversationId || current.status === 'dead' || current.launchPending) return { result: current };
    const conversations = [...(current.conversations ?? [])];
    const conversationId = randomUUID();
    const segment = newSegment(conversations, {
      id: conversationId,
      provider: current.provider,
      runtimeId: current.runtimeId ?? current.launchProfile?.runtimeId ?? runtimeForProvider(current.provider),
      launchProfile: current.launchProfile ? structuredClone(current.launchProfile) : null,
      providerSessionId: current.providerSessionId,
      startedAt: current.providerLaunchedAt ?? current.createdAt,
      startReason: 'runtime_recovery',
      // Set once the transcript is proven ours (see the recovery baseline in
      // polling), so turns already in it are not imported.
      transcriptTurnOffset: null,
    });
    const next: ManagedSession = {
      ...current,
      activeConversationId: conversationId,
      conversations: [...conversations, segment],
      // A runtime already past 'launching' keeps its status and turn.
      ...(current.status === 'launching' ? lifecycleTransition(current, 'ready') : {}),
      providerSessionFile: null,
      ...emptyActiveMirror(),
    };
    return { next, result: next };
  });
}

export async function rollbackPendingLaunch(id: string, lastError: string | null, expectedPendingLaunchAt?: string): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current?.launchPending) return { result: current };
    // A caller that names the attempt (cancelling it) never undoes a newer one.
    if (expectedPendingLaunchAt && current.launchPending.providerLaunchedAt !== expectedPendingLaunchAt) return { result: current };
    const next = {
      ...current,
      launchPending: null,
      ...lifecycleTransition(current, current.launchPending.previousStatus, current.launchPending.previousTurnPhase),
      lastError,
    };
    return { next, result: next };
  });
}

// A recovery claimed before 2026-12-13 (`resumePending`) is no longer made:
// every continue is a conversation switch now (services/transitions.ts
// continueConversation). The poller still finishes one left in flight
// (sync/transitionReconciler.ts reconcileResume) for one release; removal:
// docs/internal/watch-list.md W58.
export async function commitPendingResume(id: string, attemptId: string): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current || current.resumePending?.attemptId !== attemptId) return { result: undefined };
    const active = current.conversations?.find((conversation) => conversation.id === current.resumePending?.conversationId);
    if (!active || current.activeConversationId !== active.id || active.provider !== current.provider) return { result: undefined };
    const next = { ...current, ...lifecycleTransition(current, 'ready'), ...cliJustStarted, resumePending: null, lastError: null };
    return { next, result: next };
  });
}

export async function rollbackPendingResume(
  id: string,
  attemptId: string,
  lastError: string,
): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current || current.resumePending?.attemptId !== attemptId) return { result: current };
    const next = { ...current, ...lifecycleTransition(current, 'dead'), resumePending: null, lastError };
    return { next, result: next };
  });
}

export async function updateConversation(
  sessionId: string,
  conversationId: string,
  patch: Partial<Omit<ConversationSegment, 'id' | 'sequence'>>,
  sessionPatch: Partial<Omit<ManagedSession, 'conversations'>> = {},
): Promise<ManagedSession | undefined> {
  return store.commit(sessionId, (current) => {
    if (!current) return { result: undefined };
    const conversations = current.conversations ?? [];
    if (!conversations.some((conversation) => conversation.id === conversationId)) return { result: undefined };
    const next: ManagedSession = {
      ...current,
      ...sessionPatch,
      conversations: conversations.map((conversation) => conversation.id === conversationId ? { ...conversation, ...patch } : conversation),
    };
    const target = next.conversations?.find((conversation) => conversation.id === conversationId);
    if (conversationId === next.activeConversationId && target) {
      next.turns = target.turns;
      next.turnsSourceFile = target.transcript.file;
      next.providerSessionFile = target.transcript.file;
      next.lastUserMessageAt = target.lastUserMessageAt;
      next.lastUserMessageText = target.lastUserMessageText;
      next.deliveryUnconfirmedText = target.deliveryUnconfirmedText;
      next.pendingInteraction = target.pendingInteraction;
    }
    return { next, result: next };
  });
}

/** Resolves once every change asked for so far is on disk or has failed: stopping waits for it (main.ts), so a write under way isn't cut off. */
export const settled = (): Promise<void> => store.settled();

/** Bind an ID only while the exact runtime segment is still active and unbound. */
export async function bindObservedSessionId(
  sessionId: string,
  conversationId: string,
  runtimeId: RuntimeId,
  providerSessionId: string,
): Promise<ManagedSession | undefined> {
  // Only a runtime whose identity is observed after start may be bound
  // this way; a pinned runtime's ID was fixed at launch.
  if (getRuntimeDriver(runtimeId)?.identity.kind !== 'observed_after_start'
    || !UUID_SHAPE.test(providerSessionId)) return undefined;
  return store.commit(sessionId, (current) => {
    if (!current || current.status === 'dead' || inTransition(current)
      || current.activeConversationId !== conversationId || current.runtimeId !== runtimeId
      || current.providerSessionId !== null) return { result: undefined };
    const conversations = current.conversations ?? [];
    const active = conversations.find((conversation) => conversation.id === conversationId);
    if (!active || active.provider !== current.provider || active.runtimeId !== runtimeId
      || active.providerSessionId !== null || active.endedAt) return { result: undefined };
    const next: ManagedSession = {
      ...current,
      providerSessionId,
      conversations: conversations.map((conversation) => conversation.id === conversationId
        ? { ...conversation, providerSessionId }
        : conversation),
    };
    return { next, result: next };
  });
}

export async function endActiveConversation(
  id: string,
  endReason: 'cli_exit' | 'unknown',
  exitScreen: { at: string; text: string } | null = null,
  // What its CLI never took in (sync/untakenSends.ts), kept in the same write.
  untaken: UntakenSends | null = null,
): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    const now = new Date().toISOString();
    const conversations = (current.conversations ?? []).map((conversation) => conversation.id === current.activeConversationId
      ? { ...conversation, endedAt: now, endReason, ...(exitScreen ? { exitScreen } : {}), ...(untaken ? { unconfirmedSends: untaken.unconfirmedSends } : {}) }
      : conversation);
    const next: ManagedSession = {
      ...current,
      conversations,
      activeConversationId: null,
      provider: null,
      runtimeId: null,
      providerSessionId: null,
      providerSessionFile: null,
      providerLaunchedAt: null,
      launchProfile: null,
      launchPending: null,
      startupPrompt: null,
      ...lifecycleTransition(current, 'idle'),
      ...emptyActiveMirror(),
      ...(untaken ? { queuedSend: untaken.queuedSend } : {}),
    };
    return { next, result: next };
  });
}

// Moves the record to the trash. Its tmux is the caller's to end
// (services/sessions.ts). A trashed record is always dead and holds no
// transition claim, so nothing can start in it until it is restored.
// Its dialogue archive isn't touched. Idempotent: an already-trashed record keeps its
// deletedAt. Returns the record, or undefined when there is none.
export async function trashSession(id: string, now: string = new Date().toISOString()): Promise<ManagedSession | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    if (isTrashed(current)) return { result: current };
    const next: ManagedSession = {
      ...current,
      ...lifecycleTransition(current, 'dead'),
      deletedAt: now,
      launchPending: null,
      resumePending: null,
      clearPending: null,
      startupPrompt: null,
    };
    return { next, result: next };
  });
}

// Takes a record back out of the trash, as a dead tmux: nothing is
// relaunched — the user recovers or reopens it from there like any other
// ended session. undefined: no such record; null: it isn't in the trash.
export async function restoreSession(id: string): Promise<ManagedSession | null | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    if (!isTrashed(current)) return { result: null };
    const next: ManagedSession = {
      ...current,
      ...lifecycleTransition(current, 'dead'),
      deletedAt: null,
      launchPending: null,
      resumePending: null,
      clearPending: null,
      startupPrompt: null,
    };
    return { next, result: next };
  });
}

// Drops a trashed record for good. Only the registry record: the dialogue
// archive and the CLI's own transcripts stay where they are.
// undefined: no such record; null: it isn't in the trash.
export async function purgeSession(id: string): Promise<ManagedSession | null | undefined> {
  return store.transact((current) => {
    const session = current.get(id);
    if (!session) return { result: undefined };
    if (!isTrashed(session)) return { result: null };
    return { result: session, remove: [id] };
  });
}

// Drops a create-and-launch's session outright — not to the trash — when
// its first launch was cancelled or failed (sync/draftLaunch.ts): only
// while it is still one (`draftLaunch`, no conversation yet), so a session
// whose CLI was confirmed meanwhile is never lost. The removed record, or
// undefined when there was none to drop.
export async function discardDraftSession(id: string): Promise<ManagedSession | undefined> {
  return store.transact((current) => {
    const session = current.get(id);
    if (!session?.draftLaunch || (session.conversations?.length ?? 0) > 0) return { result: undefined };
    return { result: session, remove: [id] };
  });
}

// Marks 'dead' every managed session whose tmux was found gone (killed
// outside this tool, tmux server restarted, machine rebooted, ...) rather
// than silently dropping it, so the frontend can show why it stopped
// responding — with why it ended, as `endedBy` says for each (null: can't
// be told). Only the names tmux itself confirmed gone: a session no list
// named, or one opened since, is left as it is. Returns the sessions it
// just marked dead, so the caller can clear what their last turn left
// behind and decide what follows (see services/sessions.ts reconcileWithTmux).
export async function markTmuxGone(
  goneTmuxNames: ReadonlySet<string>,
  endedBy: (session: ManagedSession) => SessionEndedBy | null = () => null,
): Promise<ManagedSession[]> {
  return store.transact((current) => {
    const died = [...current.values()]
      .filter((session) => !isTrashed(session) && goneTmuxNames.has(session.tmuxName) && session.status !== 'dead')
      .map((session) => ({ ...session, ...lifecycleTransition(session, 'dead'), endedBy: endedBy(session) }));
    return { result: died, write: died };
  });
}

// A session marked dead whose tmux the reconcile found still there, its
// CLI running in it (services/sessions.ts reconcileWithTmux, after a list
// that missed it): back to 'ready', its turn starting over at idle. Only
// while it is still dead from being found gone ('exit' or 'lost', never the
// app's own end), in no transition, not in the trash and not closed; the
// record, or null when it isn't one to revive (undefined: no such record).
export async function reviveFound(id: string): Promise<ManagedSession | null | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    if (isTrashed(current) || current.status !== 'dead' || (current.endedBy !== 'exit' && current.endedBy !== 'lost')
      || current.spawnClosedAt || current.sessionKind === 'terminal'
      || inTransition(current)) return { result: null };
    const next: ManagedSession = { ...current, ...lifecycleTransition(current, 'ready'), lastError: null };
    return { next, result: next };
  });
}

// A terminal session's tmux opened again (services/transitions.ts
// reopenTerminal): back from 'dead' to a shell with no CLI. Only while it
// is still dead and in no transition; the record, or null when it isn't
// one to reopen (undefined: no such record).
export async function reopenedTerminal(id: string): Promise<ManagedSession | null | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    if (isTrashed(current) || current.status !== 'dead' || inTransition(current)) return { result: null };
    const next: ManagedSession = { ...current, ...lifecycleTransition(current, 'idle'), lastError: null, startupPrompt: null, terminalCommand: null, terminalSecret: false, terminalCliUnresolved: false };
    return { next, result: next };
  });
}

// A CLI the user started in a terminal session began a conversation
// (terminal/cli-conversation.ts, ADR 0080): the same session becomes a
// conversation session, in one write — its kind, the CLI, the conversation
// and its transcript (bound, the turns already in it brought in), 'ready'.
// Only while it is a running terminal session in no transition; the record,
// or null when it isn't one to change (undefined: no such record).
export async function becomeConversationFromTerminal(id: string, input: {
  provider: Provider;
  runtimeId: RuntimeId;
  launchProfile: LaunchProfileSnapshot;
  providerSessionId: string;
  transcriptFile: string;
  turns: ConversationSegment['turns'];
}): Promise<ManagedSession | null | undefined> {
  return store.commit(id, (current) => {
    if (!current) return { result: undefined };
    if (isTrashed(current) || current.sessionKind !== 'terminal' || current.status === 'dead'
      || inTransition(current)) return { result: null };
    const now = new Date().toISOString();
    const conversations = [...(current.conversations ?? [])];
    const conversationId = randomUUID();
    const lastUser = input.turns.at(-1)?.user;
    const segment: ConversationSegment = {
      ...newSegment(conversations, {
        id: conversationId,
        provider: input.provider,
        runtimeId: input.runtimeId,
        launchProfile: structuredClone(input.launchProfile),
        providerSessionId: input.providerSessionId,
        startedAt: now,
        startReason: 'terminal',
        transcriptTurnOffset: 0,
      }),
      transcript: { state: 'resolved', file: input.transcriptFile, identity: 'pinned_id' },
      turns: input.turns,
      lastUserMessageAt: lastUser?.at ?? null,
      lastUserMessageText: lastUser?.text ?? null,
    };
    const next: ManagedSession = {
      ...current,
      ...lifecycleTransition(current, 'ready'),
      sessionKind: 'conversation',
      provider: input.provider,
      runtimeId: input.runtimeId,
      providerSessionId: input.providerSessionId,
      providerSessionFile: input.transcriptFile,
      providerLaunchedAt: now,
      launchProfile: structuredClone(input.launchProfile),
      activeConversationId: conversationId,
      conversations: [...conversations, segment],
      lastUserMessageAt: segment.lastUserMessageAt,
      lastUserMessageText: segment.lastUserMessageText,
      deliveryUnconfirmedText: null,
      pendingInteraction: null,
      turns: input.turns,
      turnsSourceFile: input.transcriptFile,
      lastError: null,
      terminalCommand: null,
      terminalSecret: false,
      terminalCliUnresolved: false,
    };
    return { next, result: next };
  });
}

// Whether a terminal session's CLI began a conversation Hestia can't tell
// for sure (terminal/cli-conversation.ts): only on a terminal session.
export async function markTerminalCliUnresolved(id: string, unresolved: boolean): Promise<void> {
  await store.commit(id, (current) => {
    if (!current || current.sessionKind !== 'terminal' || (current.terminalCliUnresolved ?? false) === unresolved) return { result: undefined };
    return { next: { ...current, terminalCliUnresolved: unresolved }, result: undefined };
  });
}

/** How many folders a session remembers having been in (priorCwds): the oldest go first. */
export const PRIOR_CWDS_MAX = 10;

/** `session`'s priorCwds with `cwd` added last (once). */
function withPriorCwd(session: ManagedSession, cwd: string): string[] {
  return [...(session.priorCwds ?? []).filter((prior) => prior !== cwd), cwd].slice(-PRIOR_CWDS_MAX);
}

/**
 * A folder moved or renamed (relocation/, ADR 0102): every record's folder
 * in it — ended ones and the trash's too, so they can be resumed there —
 * put where `map` says, in one write: its cwd and the checkout it was seen
 * in (workspace root, project root); the cwd it had joins priorCwds. The
 * transcript files it names are the CLI's, not moved by this: a resume finds one by its id wherever it is
 * now and records that (services/transitions.ts verifyResumable). How many
 * records change; `write` false only counts.
 */
export async function relocateSessionPaths(map: (p: string) => string | null, write: boolean): Promise<number> {
  const moved = (p: string | null | undefined) => (p ? map(p) : null);
  return store.transact((current) => {
    const changed: ManagedSession[] = [];
    for (const session of current.values()) {
      const cwd = moved(session.cwd);
      const root = moved(session.workspace?.root);
      const projectRoot = moved(session.workspace?.projectRoot);
      if (cwd === null && root === null && projectRoot === null) continue;
      changed.push({
        ...session,
        cwd: cwd ?? session.cwd,
        ...(cwd !== null && cwd !== session.cwd ? { priorCwds: withPriorCwd(session, session.cwd) } : {}),
        ...(session.workspace ? { workspace: { ...session.workspace, root: root ?? session.workspace.root, ...(projectRoot !== null ? { projectRoot } : {}) } } : {}),
      });
    }
    return { result: changed.length, ...(write ? { write: changed } : {}) };
  });
}

/**
 * A project took another folder as its root (relocation/ reroot): of the
 * sessions `ids`, those still at `from` go to `to` (their checkout too,
 * when it was `from`), `from` joining priorCwds; any other (a subfolder,
 * one already moved) is left. How many change; `write` false only counts.
 */
export async function rerootSessionPaths(ids: readonly string[], from: string, to: string, write: boolean): Promise<number> {
  const at = (p: string | null | undefined) => (p === from ? to : null);
  return store.transact((current) => {
    const changed: ManagedSession[] = [];
    for (const id of ids) {
      const session = current.get(id);
      if (!session || session.cwd !== from) continue;
      const root = at(session.workspace?.root);
      const projectRoot = at(session.workspace?.projectRoot);
      changed.push({
        ...session,
        cwd: to,
        priorCwds: withPriorCwd(session, from),
        ...(session.workspace ? { workspace: { ...session.workspace, root: root ?? session.workspace.root, ...(projectRoot !== null ? { projectRoot } : {}) } } : {}),
      });
    }
    return { result: changed.length, ...(write ? { write: changed } : {}) };
  });
}

/** Tests only: registry changes waiting behind one still running. */
export function __queuedChangesForTests(): number {
  return store.__queuedChangesForTests();
}

export function __resetForTests(): void {
  store.__resetStoreForTests();
  transitionOwners.clear();
}
