import { launchAccountFields } from '../accounts/ids.js';
import { agentStateOfSession } from '../agent-state/session.js';
import { quotaAccountIdFor } from '../accounts/quota-account.js';
import { attachmentsInText } from '../uploads/attachments.js';
import { countUserMessages } from '../contract/continuity.js';
import type { ConversationDetail, ConversationSummary, LegacySessionDto, SegmentHandoff, SessionDto, TrashedSessionDto, Turn } from '../contract/index.js';
import { LEGACY_INTERRUPTED_MARKER, TRASH_LAST_MESSAGE_CHARS } from '../contract/sessions.js';
import { type PastedTextMark, pastedTextRanges } from '../records/pastedText.js';
import { continueDecision, lifecycleOffers, offered, toOffer } from '../runtimes/lifecycle-offers.js';
import { recordedScreenChoices } from '../runtimes/launch-screen.js';
import { recordedRuntime, startingRuntime } from '../runtimes/resolve.js';
import { runtimeForProvider } from '../runtimes/types.js';
import { type ConversationSegment, type ManagedSession, type SegmentHandoffRecord, activeTurnPhase, deriveSessionActivity, legacyStatusOf, findActiveConversation, turnsFingerprint } from '../records/types.js';
import { t } from '../i18n/index.js';
import { queuedDeliveryState } from '../sync/sendLifecycle.js';
import { isTerminalSession } from '../terminal/session.js';
import { restartGivesFullState } from '../terminal/cli-restart.js';

// What a session and its conversations look like to a client (the
// contract's DTOs), from the stored records (records/types.ts): the public fields
// only, the deprecated ones older PWAs still read, and what is derived for
// display (activity, quota account, attachments in the turns).

/** What of a conversation's handoff a client sees: all but the brief's file. */
export function publicSegmentHandoff(record: SegmentHandoffRecord | null | undefined): SegmentHandoff | null {
  if (!record) return null;
  return {
    handoffId: record.handoffId,
    trigger: record.trigger,
    fromConversationId: record.fromConversationId,
    briefSource: record.briefSource,
    source: record.source,
    briefNote: record.briefNote,
    briefNoteCode: record.briefNoteCode ?? null,
    confirm: record.confirm,
    briefAmended: record.briefAmended,
    ...(record.derived ? { derived: true } : {}),
  };
}

export type PublicConversation = ConversationDetail;

export function toPublicConversation(conversation: ConversationSegment): PublicConversation {
  return {
    id: conversation.id,
    sequence: conversation.sequence,
    kind: conversation.kind,
    provider: conversation.provider,
    ...(conversation.runtimeId ? { runtimeId: conversation.runtimeId } : {}),
    name: conversation.name ?? null,
    launchProfile: conversation.launchProfile ? {
      id: conversation.launchProfile.id,
      provider: conversation.launchProfile.provider,
      ...(conversation.launchProfile.runtimeId ? { runtimeId: conversation.launchProfile.runtimeId } : {}),
      source: conversation.launchProfile.source,
      ...(conversation.launchProfile.profileName ? { profileName: conversation.launchProfile.profileName } : {}),
      ...launchAccountFields(conversation.launchProfile),
      permissionMode: conversation.launchProfile.permissionMode ?? 'cli_default',
    } : null,
    startedAt: conversation.startedAt,
    endedAt: conversation.endedAt,
    startReason: conversation.startReason,
    endReason: conversation.endReason,
    transcript: { state: conversation.transcript.state, identity: conversation.transcript.identity },
    lastUserMessageAt: conversation.lastUserMessageAt,
    lastUserMessageText: conversation.lastUserMessageText,
    deliveryUnconfirmedText: conversation.deliveryUnconfirmedText,
    pendingInteraction: conversation.pendingInteraction,
    transcriptError: conversation.transcriptError,
    turns: publicTurns(conversation.turns, conversation.terminalMessageAts, conversation.pastedTexts),
    handoff: publicSegmentHandoff(conversation.handoff),
    userMessagesCount: conversation.transcript.state === 'resolved' ? userMessagesOf(conversation.turns) : null,
  };
}

/**
 * Turns as they are sent: each message with the uploads it refers to
 * (uploads/attachments.ts; recognized here, never stored, so old messages get them
 * too), and the parts the app sent as pasted text (records/pastedText.ts). An
 * interrupted reply is flagged, and its text still ends with the
 * old marker, as it did when the marker was the only sign, for PWAs cached
 * before the flag (removal: docs/reference/api-contract-v1.md). Stored turns never
 * carry the marker.
 */
export function publicTurns(turns: Turn[], terminalMessageAts?: readonly string[], pastedTexts?: readonly PastedTextMark[]): Turn[] {
  const fromTerminal = new Set(terminalMessageAts ?? []);
  return turns.map((turn) => {
    const withAttachments = (message: Turn['user']) => {
      const pastes = pastedTexts?.length ? pastedTextRanges(message.text, pastedTexts) : [];
      return {
        ...message,
        attachments: attachmentsInText(message.text),
        ...(pastes.length > 0 ? { pastes } : {}),
        ...(message.at && fromTerminal.has(message.at) ? { fromTerminal: true as const } : {}),
      };
    };
    const assistant = turn.assistant.interrupted
      ? { ...turn.assistant, text: turn.assistant.text ? `${turn.assistant.text}\n\n${LEGACY_INTERRUPTED_MARKER}` : LEGACY_INTERRUPTED_MARKER }
      : turn.assistant;
    return {
      ...turn,
      user: withAttachments(turn.user),
      ...(turn.followUps ? { followUps: turn.followUps.map(withAttachments) } : {}),
      assistant,
    };
  });
}

// A conversation's offers (runtimes/lifecycle-offers.ts), and the fields
// that said the same before them for clients cached from then (deprecated
// 2026-12-13; removal: docs/internal/watch-list.md W58): only why the
// conversation itself can't be continued, not a passing state of the session.
function conversationOfferFields(session: ManagedSession, conversation: ConversationSegment): Pick<ConversationSummary, 'offers' | 'resumeBlockedReason' | 'resumeBlocked'> {
  const decision = continueDecision(session, conversation);
  const own = !offered(decision) && decision.about === 'conversation' ? decision : null;
  return {
    offers: { continue: toOffer(decision) },
    resumeBlockedReason: own?.message ?? null,
    resumeBlocked: own ? { code: own.code, ...(own.params ? { params: own.params } : {}) } : null,
  };
}

// The session's offers, and `recoverable` (deprecated 2026-12-13, the same
// removal): POST /recover would continue this ended tmux's conversation.
function sessionOfferFields(session: ManagedSession): Pick<SessionDto, 'offers' | 'recoverable'> {
  const offers = lifecycleOffers(session);
  const { state } = offers.continueActive;
  return { offers, recoverable: session.status === 'dead' && (state === 'ready' || state === 'confirm') };
}

// The session DTO (contract/sessions.ts), with the fields cached older
// PWAs still read: what the endpoints that predate contract v1 send.
export type PublicManagedSession = LegacySessionDto;

export function toPublicManagedSession(session: ManagedSession): PublicManagedSession {
  const active = findActiveConversation(session);
  return {
    ...toSessionDto(session),
    // Deprecated in contract v1; see docs/reference/api-contract-v1.md.
    status: legacyStatusOf(session),
    claudeClearPending: !!session.clearPending,
    turns: publicTurns(active?.turns ?? []),
  };
}

/**
 * Whether a request asks for the contract-v1 session only (`?shape=v1`, which
 * every current client adds): then the legacy fields — above all `turns`,
 * the active conversation's every turn again, hundreds of KB on a long
 * session — are not made or sent. Without it, as before, for older PWAs.
 */
export function wantsSessionV1(req: { query?: unknown }): boolean {
  return (req.query as Record<string, unknown> | undefined)?.shape === 'v1';
}

/** A session as this request takes it (wantsSessionV1). */
export function sessionFor(req: { query?: unknown }, session: ManagedSession): SessionDto | PublicManagedSession {
  return wantsSessionV1(req) ? toSessionDto(session) : toPublicManagedSession(session);
}

/** A legacy DTO without the fields only cached PWAs read. */
const LEGACY_SESSION_FIELDS: ReadonlySet<string> = new Set<keyof LegacySessionDto>(['status', 'claudeClearPending', 'turns']);

export function withoutLegacyFields(dto: LegacySessionDto): SessionDto {
  return Object.fromEntries(Object.entries(dto).filter(([key]) => !LEGACY_SESSION_FIELDS.has(key))) as SessionDto;
}

// A conversation's turns are replaced, never changed in place, once stored
// (registry/index.ts): their count of the user's messages is worked out once per
// list of turns. Every session list made it again for every conversation,
// each message's text squeezed (2026-12-13 on dev: 125 MB a minute).
const userMessagesCounted = new WeakMap<readonly ConversationSegment['turns'][number][], number>();
function userMessagesOf(turns: ConversationSegment['turns']): number {
  let count = userMessagesCounted.get(turns);
  if (count === undefined) {
    count = countUserMessages(turns);
    userMessagesCounted.set(turns, count);
  }
  return count;
}

/** When anything last happened in the session (the DTO's lastActivityAt), without making the rest of it. */
export function sessionLastActivityAt(session: ManagedSession): string {
  return lastActivityAt(session, findActiveConversation(session));
}

// When anything last happened in the session: the later of its active
// conversation's last reply (or message) and its last send — a message just
// sent puts it first in the lists before any reply is written — else when
// the tmux opened.
function lastActivityAt(session: ManagedSession, active: ConversationSegment | undefined): string {
  const lastTurn = active?.turns.at(-1);
  const turnAt = lastTurn?.assistant.endedAt ?? lastTurn?.assistant.at ?? lastTurn?.user.at ?? null;
  const sentAt = session.lastUserMessageAt;
  if (turnAt && sentAt) return Date.parse(sentAt) > Date.parse(turnAt) ? sentAt : turnAt;
  return turnAt ?? sentAt ?? session.createdAt;
}

/** The contract-v1 session DTO, as the endpoints added with it send it. */
// Only while the CLI sits idle at its prompt: a stored one outlives the
// moment it was read until the next poll clears it.
function cliSuggestionOf(session: ManagedSession): string | null {
  if (!session.cliSuggestion || session.clearPending || session.pendingInteraction || session.startupPrompt) return null;
  return deriveSessionActivity(session) === 'idle' && activeTurnPhase(session) === 'idle' ? session.cliSuggestion : null;
}

// What the CLI's screen asks (a launch screen, a prompt) only while its
// tmux runs: once it has ended the record may still hold the last one
// read — kept for the terminal's last screen — but nothing waits for an
// answer any more (Q-T1227).
function cliMayRun(session: ManagedSession): boolean {
  return session.status !== 'dead';
}

// Only while the CLI runs: a stored one outlives it until the next poll.
function actualPermissionModeOf(session: ManagedSession): Pick<SessionDto, 'actualPermissionMode' | 'permissionModeChangedInTerminal'> {
  const actual = session.status === 'ready' && session.provider ? session.actualPermissionMode : null;
  return {
    actualPermissionMode: actual ? { mode: actual.mode, cli: actual.cli } : null,
    permissionModeChangedInTerminal: !!actual?.changedInTerminal,
  };
}

export function toSessionDto(session: ManagedSession): SessionDto {
  const profile = session.launchProfile;
  const conversations = session.conversations ?? [];
  const active = findActiveConversation(session);
  // Whose launch screen it is: a CLI on its way up in this session, else the one running.
  const screenRuntime = startingRuntime(session) ?? (active ? recordedRuntime(session, active) : undefined);
  const pending = session.clearPending;
  const isSwitch = pending?.operation === 'conversation_switch' || !!pending?.targetConversationId;
  return {
    id: session.id,
    tmuxName: session.tmuxName,
    tmuxSocket: session.tmuxSocket ?? null,
    cwd: session.cwd,
    projectId: session.projectId,
    alias: session.alias,
    autoTitle: session.autoTitle ?? null,
    sessionNumber: session.sessionNumber ?? 1,
    createdAt: session.createdAt,
    provider: session.provider,
    ...(session.runtimeId ? { runtimeId: session.runtimeId } : {}),
    providerLaunchedAt: session.providerLaunchedAt,
    lastActivityAt: lastActivityAt(session, active),
    turnPhase: activeTurnPhase(session),
    activity: deriveSessionActivity(session),
    agentState: agentStateOfSession(session),
    backgroundAgents: session.status === 'ready' ? (session.backgroundAgents ?? 0) : 0,
    backgroundTurn: session.status === 'ready' && session.backgroundTurn === true,
    cliSuggestion: cliSuggestionOf(session),
    ...actualPermissionModeOf(session),
    // Only while the CLI runs, like the permission mode.
    cliModel: session.status === 'ready' && session.provider ? (session.cliModel ?? null) : null,
    clearPending: pending && !isSwitch
      ? {
        runtimeId: pending.runtimeId
          ?? session.launchProfile?.runtimeId
          ?? (session.provider ? runtimeForProvider(session.provider) : 'legacy-unknown'),
        phase: pending.phase,
        delivery: pending.delivery ?? 'not_sent',
      }
      : null,
    conversationSwitch: isSwitch && pending?.targetConversationId
      ? { targetConversationId: pending.targetConversationId, phase: pending.phase }
      : null,
    launchStartedAt: session.launchPending?.providerLaunchedAt ?? null,
    quotaAccountId: quotaAccountIdFor(session),
    ...sessionOfferFields(session),
    endedBy: session.status === 'dead' ? session.endedBy ?? null : null,
    workspace: session.workspace ?? null,
    startupPrompt: session.startupPrompt && cliMayRun(session)
      ? {
        kind: session.startupPrompt.kind,
        ...(session.startupPrompt.screenId ? { screenId: session.startupPrompt.screenId } : {}),
        choices: recordedScreenChoices(screenRuntime, session.startupPrompt),
        ...(session.startupPrompt.question ? { question: session.startupPrompt.question } : {}),
        ...(screenRuntime ? { runtimeId: screenRuntime.runtimeId } : {}),
      }
      : null,
    undeliveredMessages: (active?.unconfirmedSends ?? [])
      .filter((send) => send.flagged)
      .map((send) => ({ text: send.text, sentAt: send.at, ...(send.cancelled ? { cancelled: true as const } : {}) })),
    // Not in the transcript yet, sent mid-reply: waiting in the CLI's queue.
    queuedMessages: (active?.unconfirmedSends ?? [])
      .filter((send) => send.midReply && !send.flagged)
      .map((send) => ({ text: send.text, sentAt: send.at })),
    lastUserMessageAt: session.lastUserMessageAt,
    lastUserMessageText: session.lastUserMessageText,
    deliveryUnconfirmedText: session.deliveryUnconfirmedText,
    // A message the host holds until its CLI can take it (services/queuedSend.ts):
    // its stage is the latest send's.
    deliveryState: queuedDeliveryState(session.queuedSend) ?? active?.deliveryState ?? null,
    queuedSend: session.queuedSend
      ? { text: session.queuedSend.text, pastes: session.queuedSend.pastes, attachments: attachmentsInText(session.queuedSend.text), sentAt: session.queuedSend.at, ...(session.queuedSend.stage === 'start_failed' && session.queuedSend.conversationId ? { conversationId: session.queuedSend.conversationId } : {}) }
      : null,
    // PWAs cached before stuckSince read the stuck hint from lastError, so
    // it is still written there for them (see "相容性與棄用" in
    // docs/reference/api-contract-v1.md). Current clients read stuckSince.
    // The conversation also open in another CLI (sync/heldElsewhere.ts): told
    // where an error is, so every client shows it without knowing the field.
    lastError: session.lastError
      ?? (session.heldElsewhere
        ? (session.heldElsewhere.tmuxSession
          ? t('session.heldElsewhere.tmux', { name: session.heldElsewhere.tmuxSession })
          : t('session.heldElsewhere.terminal'))
        : null)
      ?? (session.stuckSince ? t('session.stuck.hint') : null),
    stuckSince: session.stuckSince ?? null,
    pendingInteraction: cliMayRun(session) ? session.pendingInteraction : null,
    activeConversationId: session.activeConversationId ?? null,
    conversations: conversations.map((conversation) => ({
      id: conversation.id,
      sequence: conversation.sequence,
      provider: conversation.provider,
      ...(conversation.runtimeId ? { runtimeId: conversation.runtimeId } : {}),
      startedAt: conversation.startedAt,
      endedAt: conversation.endedAt,
      startReason: conversation.startReason,
      endReason: conversation.endReason,
      transcriptState: conversation.transcript.state,
      transcriptError: conversation.transcriptError,
      turnsCount: conversation.turns.length,
      turnsFingerprint: turnsFingerprint(conversation.turns),
      exitScreenAt: conversation.exitScreen?.at ?? null,
      ...conversationOfferFields(session, conversation),
      name: conversation.name ?? null,
      launchProfile: conversation.launchProfile ? {
        id: conversation.launchProfile.id,
        source: conversation.launchProfile.source,
        ...(conversation.launchProfile.runtimeId ? { runtimeId: conversation.launchProfile.runtimeId } : {}),
        ...(conversation.launchProfile.profileName ? { profileName: conversation.launchProfile.profileName } : {}),
        ...launchAccountFields(conversation.launchProfile),
        permissionMode: conversation.launchProfile.permissionMode ?? 'cli_default',
      } : null,
      handoff: publicSegmentHandoff(conversation.handoff),
      userMessagesCount: conversation.transcript.state === 'resolved' ? userMessagesOf(conversation.turns) : null,
    })),
    fork: session.forkOrigin ? { ...session.forkOrigin } : null,
    delegation: session.delegationOrigin ? { ...session.delegationOrigin } : null,
    closable: session.closable ? { ...session.closable } : null,
    spawnClosedAt: session.spawnClosedAt ?? null,
    adoptedFrom: session.adoptedFrom ? { server: session.adoptedFrom.server, tmuxSession: session.adoptedFrom.tmuxSession } : null,
    kind: isTerminalSession(session) ? 'terminal' : 'conversation',
    terminal: isTerminalSession(session)
      ? {
        command: session.status === 'dead' ? null : session.terminalCommand ?? null,
        secret: session.status !== 'dead' && session.terminalSecret === true,
        cliUnresolved: session.status !== 'dead' && session.terminalCliUnresolved === true,
      }
      : null,
    restartForFullState: restartGivesFullState(session),
    launchProfile: profile ? {
      id: profile.id,
      provider: profile.provider,
      ...(profile.runtimeId ? { runtimeId: profile.runtimeId } : {}),
      source: profile.source,
      ...(profile.profileName ? { profileName: profile.profileName } : {}),
      ...launchAccountFields(profile),
      delegate: profile.delegate.kind,
      permissionMode: profile.permissionMode ?? 'cli_default',
    } : null,
  };
}

// The last thing said in a turn: its reply, or its message when the reply
// has no text (yet). null when neither has any.
function lastMessageOf(turn: Turn | undefined): TrashedSessionDto['lastMessage'] {
  const reply = typeof turn?.assistant?.text === 'string' ? turn.assistant.text.trim() : '';
  const sent = typeof turn?.user?.text === 'string' ? turn.user.text.trim() : '';
  const [role, text, at] = reply
    ? ['assistant' as const, reply, turn?.assistant.at ?? null]
    : ['user' as const, sent, turn?.user.at ?? null];
  if (!text) return null;
  return { role, text: Array.from(text).slice(0, TRASH_LAST_MESSAGE_CHARS).join(''), at: typeof at === 'string' ? at : null };
}

/**
 * A trashed session as the trash lists it (contract TrashedSessionDto):
 * the public session plus when it was deleted and its last message — the
 * active conversation's last turn, else the latest conversation that has
 * any (a record from before conversations: its own turns). Records of any
 * age come through: no conversations, no provider, empty texts.
 */
export function toTrashedSessionDto(session: ManagedSession): TrashedSessionDto {
  const conversations = Array.isArray(session.conversations) ? session.conversations : [];
  const hasTurns = (conversation: ConversationSegment | undefined) => Array.isArray(conversation?.turns) && conversation.turns.length > 0;
  const active = conversations.find((conversation) => conversation.id === session.activeConversationId);
  const source = hasTurns(active)
    ? active!.turns
    : [...conversations].reverse().find(hasTurns)?.turns ?? (Array.isArray(session.turns) ? session.turns : []);
  return {
    ...toSessionDto(session),
    deletedAt: typeof session.deletedAt === 'string' ? session.deletedAt : '',
    lastMessage: lastMessageOf(source.at(-1)),
  };
}
