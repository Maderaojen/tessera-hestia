import type { Request } from 'express';
import type { Turn } from '../contract/sessions.js';
import { joinedUserText, userTextsOf } from '../contract/turnPrompt.js';
import { getProject } from '../project-store/index.js';
import path from 'node:path';
import { sessionLink } from '../contract/links.js';
import { titleOf } from '../notifications/index.js';
import * as push from '../push/index.js';
import * as registry from '../registry/index.js';
import { UPLOADS_DIR } from '../config.js';
import { claudeConversationFolder } from '../providers/claude-subagents.js';
import { findInSessionPlaces, searchPersistedSessions } from '../services/session-search.js';
import { sessionLastActivityAt } from '../session-dto/index.js';
import * as sessionStream from '../streams/session-stream.js';
import { sessionRootPids } from '../multiplexer/index.js';
import { awaitedTurnLanded } from '../sync/turns.js';
import { appSend, checkDelivered, type AppSendOutcome } from '../services/app-send.js';
import { sessionName } from '../contract/sessionName.js';
import { readyToBeTold } from '../sessions/readyToBeTold.js';
import { briefAddendumFor } from '../services/brief-addendum.js';
import { registerSessionHold, sessionHold } from '../services/session-holds.js';
import { readSession } from '../spawn/session.js';
import { onRelaySettled, relayToSession } from './session-relays.js';
import { resolvedBinding } from '../sync/binding.js';
import { isLoginRequest } from '../routes/login-guard.js';
import { activeTurnPhase, isTrashed, type ConversationSegment, type ManagedSession, type TurnEndReason, type TurnPhase } from '../records/types.js';
import { itemDetailFor, lookupTurnProcess, type TurnProcessLookup } from '../process/service.js';
import { claudeEditedFiles } from '../process/claude.js';
import { codexEditedFiles } from '../process/codex.js';
import { turnGitChanges, uncommittedChangedSince } from '../process/git.js';
import { claudeSubagentRuns } from '../process/subagents.js';
import type { ProcessTurn } from '../process/types.js';
import { lifecycleEvents, turnView } from '../cli-events/index.js';
import { isTurnEnd } from '../cli-events/types.js';
import type { ProcessItemDetail } from '../contract/process.js';
import { segmentRuntime } from '../runtimes/resolve.js';
import type { ModuleCompaction, ModuleHost, ModuleOpening, ModuleSendOutcome, ModuleSession, ModuleSessionFiles, ModuleSessionIdentity, ModuleTextHit, ModuleTurn, ModuleTurnActivity, ModuleTurnEnded } from './types.js';

// The sessions as an optional module reads them (ModuleHost.sessions): names,
// finished turns across every conversation of the session (a handoff's new
// segment included), and what a module may write — the name made for a
// session without an alias,
// and a message sent as the user's, through the composer's own send
// (services/app-send.ts, 2026-11-10: the ledger's 回答).

const NO_TURN_CHANGES = { newTurns: [], grownLast: null };

/** Its finished turns, oldest first, each with its conversation's id: a reply still being written isn't one. */
export function finishedPlacesOf(session: ManagedSession): { conversationId: string; turn: Turn }[] {
  const replyingId = activeTurnPhase(session) === 'replying' ? session.activeConversationId ?? null : null;
  const conversations = [...(session.conversations ?? [])].sort((a, b) => a.sequence - b.sequence);
  return conversations.flatMap((conversation) => {
    // While replying, the last stored turn is the one being written, once its message is in.
    const unfinished = conversation.id === replyingId && awaitedTurnLanded(conversation, NO_TURN_CHANGES);
    return (unfinished ? conversation.turns.slice(0, -1) : conversation.turns).map((turn) => ({ conversationId: conversation.id, turn }));
  });
}

/** Its finished turns, oldest first: a reply still being written isn't one. */
export function finishedTurnsOf(session: ManagedSession): Turn[] {
  return finishedPlacesOf(session).map((place) => place.turn);
}

export function moduleTurnOf(turn: Turn, conversationId?: string): ModuleTurn {
  const user = joinedUserText(userTextsOf(turn));
  return { user, assistant: turn.assistant.text, at: turn.user.at, ...(conversationId !== undefined ? { conversationId, turnIndex: turn.index } : {}) };
}

// One session's places where the words are said, at most `limit`: page by
// page as GET /sessions/search reads them (it stops each page after a
// number of messages, so a long session takes a few).
function findInSession(session: ManagedSession, text: string, limit: number): ModuleTextHit[] {
  const hits: ModuleTextHit[] = [];
  let cursor: string | undefined;
  do {
    const page = searchPersistedSessions([session], text, limit - hits.length, cursor);
    for (const hit of page.results) {
      hits.push({ sessionId: hit.sessionId, conversationId: hit.conversationId, turnIndex: hit.turnIndex, part: hit.part, followUpIndex: hit.followUpIndex, at: hit.at, snippet: hit.snippet });
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor && hits.length < limit);
  return hits;
}

export function openingsOf(session: ManagedSession): ModuleOpening[] {
  const conversations = [...(session.conversations ?? [])].sort((a, b) => a.sequence - b.sequence);
  return conversations.flatMap((conversation) => {
    const first = conversation.turns.find((turn) => turn.user.text.trim());
    return first ? [{ conversationId: conversation.id, turnIndex: first.index, part: 'user' as const, followUpIndex: null, at: first.user.at, text: first.user.text }] : [];
  });
}

async function moduleSessionOf(session: ManagedSession): Promise<ModuleSession> {
  const project = await getProject(session.projectId);
  const folder = session.cwd.split('/').filter(Boolean).at(-1) ?? session.cwd;
  return {
    id: session.id,
    alias: session.alias,
    autoTitle: session.autoTitle ?? null,
    projectName: project?.name ?? folder,
    projectId: session.projectId,
    sessionNumber: session.sessionNumber ?? null,
    cwd: session.cwd,
    finishedTurns: finishedTurnsOf(session).length,
    replying: activeTurnPhase(session) === 'replying',
    lastActivityAt: sessionLastActivityAt(session),
    ...(session.delegationOrigin ? { delegate: true } : {}),
  };
}

/**
 * A session's files (types.ts ModuleSessionFiles): its uploads' folder
 * (routes/uploads.ts, `<UPLOADS_DIR>/<session id>/`), each conversation's
 * transcript as bound, and beside a Claude Code one the folder it keeps for
 * that conversation (providers/claude-subagents.ts).
 */
export function sessionFilesOf(session: ManagedSession): ModuleSessionFiles {
  const transcripts: ModuleSessionFiles['transcripts'] = [];
  for (const conversation of session.conversations ?? []) {
    const file = conversation.transcript?.file;
    if (!file) continue;
    transcripts.push({ provider: conversation.provider, file, folders: conversation.provider === 'claude' ? [claudeConversationFolder(file)] : [] });
  }
  return {
    id: session.id,
    projectId: session.projectId,
    alias: session.alias,
    autoTitle: session.autoTitle ?? null,
    sessionNumber: session.sessionNumber ?? null,
    cwd: session.cwd,
    lastActivityAt: sessionLastActivityAt(session),
    trashed: isTrashed(session),
    recordBytes: Buffer.byteLength(JSON.stringify(session)),
    uploads: path.join(UPLOADS_DIR, session.id),
    transcripts,
  };
}

/** The header the `hestia` command says its tmux's name in (types.ts ModuleSessionIdentity). */
export const TMUX_NAME_HEADER = 'x-hestia-tmux';

export function identityOf(session: ManagedSession): ModuleSessionIdentity {
  const workspace = session.workspace ?? null;
  const active = session.conversations?.find((conversation) => conversation.id === session.activeConversationId);
  return {
    sessionId: session.id,
    sessionNumber: session.sessionNumber ?? null,
    projectId: session.projectId,
    conversationId: session.activeConversationId ?? null,
    turn: finishedTurnsOf(session).length,
    branch: workspace?.branch ?? null,
    onDefaultBranch: workspace?.defaultBranch ?? false,
    worktree: workspace?.linkedWorktree ? workspace.root : null,
    providerSessionId: active?.providerSessionId ?? null,
    provider: active?.provider ?? null,
    launchedByApp: active ? active.startReason !== 'adopted' : false,
  };
}

async function identify(req: Request): Promise<ModuleSessionIdentity | null> {
  // A login is the user, not a session, whatever it sends.
  if (isLoginRequest(req)) return null;
  const name = req.get(TMUX_NAME_HEADER)?.trim();
  if (!name) return null;
  const session = (await registry.listSessions()).find((candidate) => candidate.tmuxName === name);
  return session && !isTrashed(session) ? identityOf(session) : null;
}

/** The ends that are a reply over, not the user's stop (types.ts TurnEndReason). */
const REPLY_ENDS = new Set<TurnEndReason>(['hook', 'transcript', 'quiescence', 'pane']);

/**
 * The turn that just ended, when a session's update says one did: its
 * reply was being written (`previous`) and it ended however it did — the
 * CLI's hook, the transcript, or the fallback's pane (a CLI without a
 * hook) — but not the user's stop. One the hook confirms later is told
 * again (hookEndOf). Version 4: the pane's end is told too.
 */
export function turnEndOf(previous: TurnPhase | null | undefined, session: ManagedSession): ModuleTurnEnded | null {
  if (previous !== 'replying' || activeTurnPhase(session) !== 'idle') return null;
  if (!session.turnEndedBy || !REPLY_ENDS.has(session.turnEndedBy)) return null;
  return lastTurnOf(session);
}

/**
 * A turn end the CLI's hook told while the session was already idle
 * (cli-events/, ManagedSession.cliTurnEndedAt): the turn the app had ended
 * on a guess, a stop hook's continuation of it, the CLI's own turn. The
 * last turn, told again; a module reads a turn told twice once.
 */
export function hookEndOf(previous: SeenTurn | undefined, session: ManagedSession): ModuleTurnEnded | null {
  if (!previous || previous.phase !== 'idle' || activeTurnPhase(session) !== 'idle') return null;
  if (!session.cliTurnEndedAt || session.cliTurnEndedAt === previous.cliTurnEndedAt) return null;
  return lastTurnOf(session);
}

/**
 * The reply the CLI handed its hook for the turn just ended: the end
 * matched to the turn of the latest send by its prompt id; for an end told
 * while idle (hookEndOf), the latest end, which is the one just noted.
 * null without a hook or without an end of that turn.
 */
async function hookReplyOf(session: ManagedSession, latestEnd: boolean): Promise<string | null> {
  const conversation = session.conversations?.find((candidate) => candidate.id === session.activeConversationId);
  const events = await lifecycleEvents(conversation);
  if (!events.length) return null;
  if (latestEnd) return events.filter(isTurnEnd).at(-1)?.reply ?? null;
  const since = Date.parse(conversation?.lastUserMessageAt ?? session.lastUserMessageAt ?? '');
  return turnView(events, since).ended?.reply ?? null;
}

/** What the turn-end watch keeps of a session between its updates. */
export type SeenTurn = { phase: TurnPhase | null; backgroundTurn: boolean; cliTurnEndedAt: string | null };

export const seenTurnOf = (session: ManagedSession): SeenTurn => ({
  phase: activeTurnPhase(session), backgroundTurn: session.backgroundTurn === true, cliTurnEndedAt: session.cliTurnEndedAt ?? null,
});

/**
 * The turn the CLI opened by itself that just stopped, when a session's
 * update says so: woken with no prompt (a subagent's hand-back, a
 * background task's notification, a peer's message), it replies while the
 * session stays idle — only `backgroundTurn` (sync/backgroundAgents.ts)
 * says a turn is going — so no reply-to-idle change ever comes. Its reply
 * lands on the last stored turn (sync/turns.ts diffTurns), which is what
 * ended: the same turn again (the ledger reads it as that turn's next
 * part, docs/specs/work-ledger.md §13 rule 5). `backgroundTurn` also goes
 * out when the transcript went quiet with the turn still open, or when a
 * send takes over: the caller asks the transcript that it closed
 * (cliTurnClosed), a send leaves the session replying. Observed on
 * Claude Code 2.1.318, the CLI's undocumented behaviour
 * (cli-version-alignment.md). Version 3.
 */
export function cliTurnEndOf(previous: SeenTurn | undefined, session: ManagedSession): ModuleTurnEnded | null {
  // A CLI whose hook tells its turns: hookEndOf tells this one.
  if (session.cliTurnEndedAt) return null;
  if (!previous || previous.phase !== 'idle' || !previous.backgroundTurn) return null;
  if (activeTurnPhase(session) !== 'idle' || session.backgroundTurn === true) return null;
  return lastTurnOf(session);
}

/** Whether the transcript says no turn is going any more (the CLI wrote its end). */
async function cliTurnClosed(session: ManagedSession): Promise<boolean> {
  const binding = resolvedBinding(session);
  if (!binding?.adapter.openTurnAtEnd) return false;
  return (await binding.adapter.openTurnAtEnd(binding.file).catch(() => undefined)) === null;
}

function lastTurnOf(session: ManagedSession): ModuleTurnEnded | null {
  const conversation = session.conversations?.find((candidate) => candidate.id === session.activeConversationId);
  const last = conversation?.turns.at(-1);
  if (!conversation || !last) return null;
  return {
    sessionId: session.id,
    conversationId: conversation.id,
    turnIndex: last.index,
    provider: conversation.provider ?? null,
    providerSessionId: conversation.providerSessionId ?? null,
    launchedByApp: conversation.startReason !== 'adopted',
  };
}

/**
 * What a turn read from its transcript did (types.ts ModuleTurnActivity):
 * the last of its text messages is the reply; each command with its full
 * text and how it ended (`detail` is the level-4 detail of a tool item).
 */
export function activityOf(turn: ProcessTurn, detail: (itemId: string) => ProcessItemDetail | null, editedFiles: number, commits: string[]): ModuleTurnActivity {
  const texts = turn.events.filter((event) => event.type === 'text');
  const runs: ModuleTurnActivity['runs'] = [];
  for (const event of turn.events) {
    if (event.type !== 'tool' || event.kind !== 'run' || event.status === 'running') continue;
    const found = detail(event.id);
    runs.push({ command: found?.input ?? event.label, ok: event.status === 'ok', exitCode: typeof found?.exitCode === 'number' ? found.exitCode : null });
  }
  return { reply: texts.at(-1)?.text ?? null, runs, editedFiles, commits };
}

/**
 * The CLI version that wrote the transcript, as it says (its latest
 * record that says): Claude Code's `version` on each record, Codex's
 * `session_meta.payload.cli_version`. A field of the transcript, not a
 * documented interface (cli-version-alignment.md); null when none says.
 */
export function transcriptCliVersion(provider: 'claude' | 'codex', records: readonly unknown[]): string | null {
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i] as Record<string, unknown> | null;
    if (!record || typeof record !== 'object') continue;
    const value = provider === 'claude'
      ? record.version
      : record.type === 'session_meta' ? (record.payload as Record<string, unknown> | null)?.cli_version : undefined;
    if (typeof value === 'string' && value) return value;
  }
  return null;
}

/**
 * The turn's activity out of what the transcript reader found
 * (lookupTurnProcess) and the turn's commits: the one place a module's
 * ModuleTurnActivity is made from a CLI's transcript, so the ledger's
 * compatibility tests go through it.
 */
export function activityOfLookup(lookup: Extract<TurnProcessLookup, { status: 'ok' }>, cwd: string | null, commits: string[]): ModuleTurnActivity {
  const edited = lookup.provider === 'claude' ? claudeEditedFiles(lookup.records, lookup.turn) : codexEditedFiles(lookup.records, lookup.turn, cwd);
  return {
    ...activityOf(lookup.turn, (itemId) => itemDetailFor(lookup, itemId), new Set(edited.map((edit) => edit.file)).size, commits),
    cliVersion: transcriptCliVersion(lookup.provider, lookup.records),
  };
}

/**
 * The commands the turn's subagents ran while it went on (Claude Code
 * only, from their own transcripts: process/subagents.ts): from the turn's
 * first message up to the next turn's (`until`; null for the latest, whose
 * background subagents may still be at it — their hand-back wakes this same
 * turn). None for another CLI or without the transcript's file.
 */
export async function subagentRunsOf(lookup: Extract<TurnProcessLookup, { status: 'ok' }>, transcriptFile: string | null, until: string | null): Promise<ModuleTurnActivity['runs']> {
  if (lookup.provider !== 'claude' || !transcriptFile) return [];
  const runs = await claudeSubagentRuns(transcriptFile, lookup.turn.user.at, until).catch(() => []);
  return runs.map(({ command, ok, exitCode }) => ({ command, ok, exitCode }));
}

/**
 * The turn's activity (activityOfLookup) with its subagents' commands
 * (subagentRunsOf): what turnActivity hands a module, so the ledger's
 * compatibility tests go through it too.
 */
export async function turnActivityOfLookup(lookup: Extract<TurnProcessLookup, { status: 'ok' }>, cwd: string | null, commits: string[], transcriptFile: string | null, until: string | null): Promise<ModuleTurnActivity> {
  const activity = activityOfLookup(lookup, cwd, commits);
  const subagents = await subagentRunsOf(lookup, transcriptFile, until);
  return subagents.length ? { ...activity, runs: [...activity.runs, ...subagents] } : activity;
}

/** When the turn after this one began (its first message), null when it is the latest. */
export function nextTurnAt(turns: readonly Turn[], turnIndex: number): string | null {
  return turns.filter((turn) => turn.index > turnIndex).sort((a, b) => a.index - b.index)[0]?.user.at ?? null;
}

async function turnActivity(id: string, conversationId: string, turnIndex: number): Promise<ModuleTurnActivity | null> {
  const session = await registry.getSession(id);
  const conversation: ConversationSegment | undefined = session?.conversations?.find((candidate) => candidate.id === conversationId);
  if (!session || isTrashed(session) || !conversation) return null;
  const lookup = await lookupTurnProcess(session, conversation, turnIndex);
  if (lookup.status !== 'ok') return null;
  const git = await turnGitChanges(session, conversation, turnIndex).catch(() => null);
  const commits = (git?.repos ?? []).flatMap((repo) => repo.commits.map((commit) => commit.sha));
  // Files changed and not committed since the turn began, by any means (shell commands too):
  // only for the session's latest turn (`uncommitted` is null for an earlier one).
  const since = git?.since ?? null;
  let uncommittedFiles = 0;
  if (since) for (const repo of git!.repos) if (repo.uncommitted) uncommittedFiles += await uncommittedChangedSince(repo.root, since);
  const activity = await turnActivityOfLookup(lookup, session.cwd, commits, conversation.transcript.file ?? null, nextTurnAt(conversation.turns, turnIndex));
  return { ...activity, uncommittedFiles };
}

/** Where a conversation's CLI compacted it (types.ts sessions.compactions). */
async function compactions(id: string, conversationId: string): Promise<ModuleCompaction[] | null> {
  const session = await registry.getSession(id);
  const conversation: ConversationSegment | undefined = session?.conversations?.find((candidate) => candidate.id === conversationId);
  if (!session || isTrashed(session) || !conversation) return null;
  const file = conversation.transcript.state === 'resolved' ? conversation.transcript.file : null;
  const adapter = file ? segmentRuntime(conversation) : undefined;
  if (!file || !adapter?.parseCompactions) return [];
  return adapter.parseCompactions(file).catch((err: unknown) => {
    console.error(`[module-host] compactions_unreadable session=${id} conversation=${conversationId}`, err);
    return [];
  });
}

/** A send's refusals that mean no CLI is running there; any other is a failure (types.ts ModuleSendOutcome). */
const NOT_RUNNING = new Set<string>(['not_found', 'session_dead', 'no_active_conversation']);

/** What the app's send came to, as a module reads it (types.ts ModuleSendOutcome). */
export function moduleSendOutcomeOf(outcome: AppSendOutcome): ModuleSendOutcome {
  if (outcome.status === 'sent') return { status: 'sent', queued: outcome.queued };
  if (outcome.status === 'blocked') return { status: 'held', reason: outcome.reason };
  // A screen the CLI's box can't be told on waits for the user as a prompt does.
  if (outcome.code === 'launch_screen_unknown') return { status: 'held', reason: 'launch_screen_unknown' };
  return NOT_RUNNING.has(outcome.code) ? { status: 'not_running', message: outcome.reason } : { status: 'failed', code: outcome.code, message: outcome.reason };
}

/** A message as the user's (types.ts sessions.send): the composer's send; nothing started for a session not running. */
export async function sendAsUser(id: string, text: string): Promise<ModuleSendOutcome> {
  const session = await registry.getSession(id);
  if (!session || isTrashed(session)) return { status: 'not_running', message: 'not found' };
  try {
    return moduleSendOutcomeOf(await appSend(id, text));
  } catch (err) {
    console.error('[module-host] sending as the user failed', err);
    return { status: 'failed', code: 'send_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

export function createModuleSessions(): ModuleHost['sessions'] {
  return {
    async list() {
      return Promise.all((await registry.listSessions()).map(moduleSessionOf));
    },
    async get(id) {
      const session = await registry.getSession(id);
      return session ? moduleSessionOf(session) : null;
    },
    async recentTurns(id, count) {
      const session = await registry.getSession(id);
      return session ? finishedPlacesOf(session).slice(-Math.max(0, count)).map((place) => moduleTurnOf(place.turn, place.conversationId)) : [];
    },
    async findText(text, { limit, perSession, sessionId }) {
      const query = text.trim().normalize('NFC');
      if (!query || limit < 1 || perSession < 1) return [];
      const all = await registry.listSessions();
      const sessions = (sessionId ? all.filter((session) => session.id === sessionId) : all)
        .map((session) => ({ session, last: sessionLastActivityAt(session) }))
        .sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0));
      const hits: ModuleTextHit[] = [];
      for (const { session } of sessions) {
        hits.push(...findInSession(session, query, Math.min(perSession, limit - hits.length)));
        if (hits.length >= limit) break;
      }
      return hits;
    },
    async findPlaces(id, query) {
      const session = await registry.getSession(id);
      return session ? findInSessionPlaces(session, query) : null;
    },
    async openings(id) {
      const session = await registry.getSession(id);
      return session ? openingsOf(session) : [];
    },
    async panes() {
      const [roots, sessions] = await Promise.all([sessionRootPids(), registry.listSessions()]);
      const byTmux = new Map(sessions.map((session) => [session.tmuxName, session.id]));
      const panes = new Map<number, string>();
      for (const [pid, tmuxName] of roots) {
        const id = byTmux.get(tmuxName);
        if (id) panes.set(pid, id);
      }
      return panes;
    },
    async files() {
      const files: ModuleSessionFiles[] = [];
      // A record each, giving the event loop a turn now and then: a registry of years is tens of MB.
      for (const [index, session] of (await registry.listAllSessions()).entries()) {
        if (index % 25 === 24) await new Promise((resolve) => setImmediate(resolve));
        files.push(sessionFilesOf(session));
      }
      return files;
    },
    async recorded(id) {
      return (await registry.getSessionRecord(id)) !== undefined;
    },
    async setAutoTitle(id, title) {
      const session = await registry.getSession(id);
      if (!session) return false;
      if ((session.autoTitle ?? null) === title) return true;
      return !!(await registry.updateSession(id, { autoTitle: title }));
    },
    identify,
    async identity(id) {
      const session = await registry.getSession(id);
      return session && !isTrashed(session) ? identityOf(session) : null;
    },
    onTurnEnded(listener) {
      // Each session as last seen; the first update only sets it.
      const seen = new Map<string, SeenTurn>();
      const tellNow = (ended: ModuleTurnEnded) => {
        try {
          listener(ended);
        } catch (err) {
          console.error('[module-host] turn-ended listener failed', err);
        }
      };
      // With the reply the CLI handed its hook for that turn, when it did.
      const tell = (ended: ModuleTurnEnded, session: ManagedSession, byHookWhileIdle = false) => {
        void hookReplyOf(session, byHookWhileIdle)
          .catch(() => null)
          .then((reply) => tellNow(reply === null ? ended : { ...ended, reply }));
      };
      return sessionStream.observeAll((sessionId, event) => {
        if (event.type === 'deleted') {
          seen.delete(sessionId);
          return;
        }
        const previous = seen.get(sessionId);
        seen.set(sessionId, seenTurnOf(event.session));
        if (isTrashed(event.session)) return;
        const ended = turnEndOf(previous?.phase, event.session);
        if (ended) {
          tell(ended, event.session);
          return;
        }
        const byHook = hookEndOf(previous, event.session);
        if (byHook) {
          tell(byHook, event.session, true);
          return;
        }
        // The CLI's own turn: only once its transcript says it stopped.
        const byCli = cliTurnEndOf(previous, event.session);
        if (byCli) {
          void cliTurnClosed(event.session).then((closed) => { if (closed) tellNow(byCli); })
            .catch((err: unknown) => console.error('[module-host] reading the CLI\'s own turn end failed', err));
        }
      });
    },
    turnActivity,
    compactions,
    send: sendAsUser,
    async title(id) {
      const session = await registry.getSession(id);
      if (!session) return null;
      const project = (await getProject(session.projectId))?.name ?? null;
      const name = sessionName({ cwd: session.cwd, alias: session.alias, autoTitle: session.autoTitle ?? null, sessionNumber: session.sessionNumber }, project);
      return { name, project, cwd: session.cwd };
    },
    async readyForInput(id, now) {
      const activity = await readSession(id);
      if (!activity) return null;
      return readyToBeTold(activity, (await sessionHold(id)).busy, now);
    },
    delivered: checkDelivered,
    async cliRunning(id) {
      const activity = await readSession(id);
      if (!activity) return null;
      return activity.running || activity.switching || activity.launching;
    },
    registerHold: registerSessionHold,
    briefAddendum: briefAddendumFor,
    async notify(id, { body, topic, event }) {
      const session = await registry.getSession(id);
      if (!session) return;
      await push.sendToAll({ title: titleOf(session), body, url: sessionLink(id), tag: `${id}:${topic}` }, { event, sessionId: id });
    },
    relay: relayToSession,
    onRelaySettled,
    onChanged(listener) {
      return sessionStream.observeAll((sessionId, event) => {
        if (event.type === 'deleted' || isTrashed(event.session)) {
          listener(sessionId, null);
          return;
        }
        void moduleSessionOf(event.session).then((session) => listener(sessionId, session))
          .catch((err: unknown) => console.error('[module-host] session change failed', err));
      });
    },
  };
}
