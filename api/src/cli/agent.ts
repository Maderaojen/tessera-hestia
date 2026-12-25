// `hestia agent …`: one set of commands for an agent directing another
// (ADR 0078 §2) — find one, start a new one
// on a piece of work, tell it something, read its state and conversation,
// review, stop, deliver. Each runs what the older commands do (delegate.ts,
// session.ts, conversation.ts), so there is one behavior and two names
// until the old ones go (docs/internal/watch-list.md W22). The description
// is agent-commands/help.ts, also what every Claude Code Hestia launches is told.
//
// What it adds: an <id> may be a session's or a delegation's (its
// session); `read` and `status` say the agent's state first, in the one set
// (contract/agentState.ts); `new --ticket <id>` works in the ticket's own
// workspace (ADR 0078 §2「worktree 屬於工單」), asked of the ledger module
// the way `hestia ledger worktree <id>` asks (cli/modules.ts), never a
// worktree of the delegation's own.
//
// Handoffs and branch lines have no command: only the user (the app's
// 「交給…」) or the system starts them (ADR 0023 §1); the agent taking over
// reads with `agent read`.
import { agentStateOf, type AgentState, type AgentStateSource } from '../contract/agentState.js';
import type { DelegationListResponse } from '../contract/delegation.js';
import type { SessionDto } from '../contract/sessions.js';
import { currentLocale, t, type MessageKey } from '../i18n/index.js';
import { sessionName, type SessionNamed } from '../contract/sessionName.js';
import { AGENT_USAGE, agentHelp } from '../agent-commands/help.js';
import { conversationCommand } from './conversation.js';
import { delegateCommand, parseStartArgs, startDelegation, type DelegateDeps } from './delegate.js';
import { SESSION_STATE_WORDS, sessionCommand } from './session.js';
import type { ModuleCliResult } from './modules.js';
import { usageNamed } from './usage.js';

/** A ticket's workspace as `hestia ledger worktree <id> --json` answers it, or why there is none. */
export type TicketWorkspace =
  | { ok: true; path: string; branch: string }
  /** In line for a place (ADR 0107): not a failure (Q-T1352); `message` says its place. */
  | { ok: false; queued: true; message: string }
  | { ok: false; queued?: false; message: string };

export type AgentDeps = DelegateDeps & {
  now(): Date;
  /** The name this install's command goes by (hestia-dev for dev). */
  commandName: string;
  /** Asks the ledger module for a ticket's workspace (opened, or the one it has). */
  ticketWorkspace(ticketId: string): Promise<TicketWorkspace>;
};

type Listed = SessionNamed & Pick<SessionDto, 'id' | 'activity'> & Partial<Pick<SessionDto, 'agentState' | 'backgroundAgents' | 'backgroundTurn'>> & { tmuxName?: string };

/**
 * `hestia ledger worktree <id> --json`'s answer (modules.ts callModuleCli)
 * as a TicketWorkspace: the module's own format, read here only — anything
 * else is said as it came, never guessed.
 */
export function readTicketWorkspace(result: ModuleCliResult): TicketWorkspace {
  if (result.kind === 'missing') return { ok: false, message: t('cli.agent.noTicketFeature') };
  if (result.kind === 'refused') return { ok: false, message: result.error === null ? result.code : `${result.code}: ${result.error}` };
  if (result.exitCode !== 0) return { ok: false, message: result.stdout.trim() };
  try {
    const parsed = JSON.parse(result.stdout) as { path?: unknown; branch?: unknown; queued?: unknown; position?: unknown };
    if (typeof parsed.path === 'string' && typeof parsed.branch === 'string') return { ok: true, path: parsed.path, branch: parsed.branch };
    // Every place taken: the ticket is in line (ADR 0107); this session is told when it has its worktree.
    if (parsed.queued === true) {
      return { ok: false, queued: true, message: typeof parsed.position === 'number' ? t('cli.agent.ticketQueued', { position: parsed.position }) : t('cli.agent.ticketQueuedNotStarted') };
    }
  } catch {
    // Not the JSON asked for: an older module.
  }
  return { ok: false, message: result.stdout.trim() };
}

const usageOf = (deps: AgentDeps) => usageNamed(AGENT_USAGE, deps.commandName);

/** The session an id names: a session's own, or a delegation's delegate. */
async function sessionOf(id: string, sessions: readonly Listed[], deps: AgentDeps): Promise<Listed> {
  const session = sessions.find((each) => each.id === id);
  if (session) return session;
  const { delegations } = await deps.api<DelegationListResponse>('/delegations');
  const delegation = delegations.find((each) => each.id === id) ?? deps.fail(t('cli.agent.unknownId', { id }));
  const child = delegation.childSessionId ? sessions.find((each) => each.id === delegation.childSessionId) : undefined;
  return child ?? deps.fail(t('cli.agent.noSession', { id, state: delegation.state }));
}

const STATE_WORDS: Record<AgentState, MessageKey> = {
  working: 'cli.agent.state.working',
  waiting_for_you: 'cli.agent.state.waitingForYou',
  stuck: 'cli.agent.state.stuck',
  done: 'cli.agent.state.done',
  idle: 'cli.agent.state.idle',
  unknown: 'cli.agent.state.unknown',
};

const SOURCE_WORDS: Record<AgentStateSource, MessageKey> = {
  hook: 'cli.agent.source.hook',
  transcript: 'cli.agent.source.transcript',
  app: 'cli.agent.source.app',
  screen: 'cli.agent.source.screen',
  none: 'cli.agent.source.none',
};

/** One line: the agent's state in the one set, and where it was read from. */
export function stateLine(session: Listed): string {
  const name = sessionName(session, null);
  const reading = agentStateOf(session);
  if (!reading) return t('cli.agent.notRunning', { name, id: session.id, activity: t(SESSION_STATE_WORDS[session.activity] ?? 'cli.session.stateEnded') });
  return t('cli.agent.stateLine', { name, id: session.id, state: t(STATE_WORDS[reading.state]), source: t(SOURCE_WORDS[reading.source]) });
}

async function ownSession(sessions: readonly Listed[], deps: AgentDeps): Promise<Listed | null> {
  const name = deps.tmuxName();
  return name ? sessions.find((each) => each.tmuxName === name) ?? null : null;
}

async function newAgent(args: string[], deps: AgentDeps): Promise<void> {
  let ticket: string | null = null;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--ticket') ticket = args[++i] ?? deps.fail(`--ticket needs a ticket id\n${usageOf(deps)}`);
    else if (args[i] === '--worktree') deps.fail(t('cli.agent.noWorktree'));
    else rest.push(args[i]!);
  }
  const parsed = parseStartArgs(rest);
  if (typeof parsed === 'string') deps.fail(`${parsed}\n${usageOf(deps)}`);
  if (!ticket) {
    await startDelegation(parsed, deps);
    return;
  }
  const workspace = await deps.ticketWorkspace(ticket);
  // In line: what was asked is noted, nothing went wrong (exit 0, Q-T1352); the agent starts once it has its place.
  if (!workspace.ok && workspace.queued) {
    deps.log(workspace.message);
    return;
  }
  if (!workspace.ok) deps.fail(workspace.message);
  await startDelegation(parsed, deps, workspace.path);
  deps.log(t('cli.agent.inTicket', { path: workspace.path, branch: workspace.branch }));
}

async function read(args: string[], deps: AgentDeps): Promise<void> {
  const conversation = { ...deps, usage: usageOf(deps) };
  const [first, ...rest] = args;
  if (!first || first.startsWith('-')) {
    // Its own, or --upstream: the state line is its own.
    if (!args.includes('--upstream')) {
      const own = await ownSession(await deps.api<Listed[]>('/sessions'), deps);
      if (own) deps.log(stateLine(own));
    }
    await conversationCommand(['show', ...args], conversation);
    return;
  }
  const session = await sessionOf(first, await deps.api<Listed[]>('/sessions'), deps);
  deps.log(stateLine(session));
  await conversationCommand(['show', '--session', session.id, ...rest], conversation);
}

async function status(args: string[], deps: AgentDeps): Promise<void> {
  const [id, ...rest] = args;
  if (!id || id.startsWith('-') || rest.length) {
    await delegateCommand(['status', ...args], deps);
    return;
  }
  const sessions = await deps.api<Listed[]>('/sessions');
  if (sessions.some((each) => each.id === id)) {
    deps.log(stateLine(sessions.find((each) => each.id === id)!));
    return;
  }
  const { delegations } = await deps.api<DelegationListResponse>('/delegations');
  const delegation = delegations.find((each) => each.id === id) ?? deps.fail(t('cli.agent.unknownId', { id }));
  await delegateCommand(['status', id], deps);
  const session = delegation.childSessionId ? sessions.find((each) => each.id === delegation.childSessionId) : undefined;
  if (session) deps.log(`  ${stateLine(session)}`);
}

async function tell(args: string[], deps: AgentDeps): Promise<void> {
  const [id, ...rest] = args;
  const session = { ...deps, usage: AGENT_USAGE };
  if (!id || id.startsWith('-')) {
    await sessionCommand(['send', ...args], session);
    return;
  }
  const target = await sessionOf(id, await deps.api<Listed[]>('/sessions'), deps);
  await sessionCommand(['send', target.id, ...rest], session);
}

export async function agentCommand(args: string[], deps: AgentDeps): Promise<void> {
  const [sub, ...rest] = args;
  const delegate = { ...deps, usage: usageOf(deps) };
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') deps.log(agentHelp(deps.commandName, currentLocale()));
  else if (sub === 'find') await sessionCommand(['find', ...rest], { ...deps, usage: AGENT_USAGE });
  else if (sub === 'new') await newAgent(rest, delegate);
  else if (sub === 'tell') await tell(rest, deps);
  else if (sub === 'read') await read(rest, deps);
  else if (sub === 'status') await status(rest, delegate);
  else if (sub === 'review' || sub === 'stop' || sub === 'done') await delegateCommand([sub, ...rest], delegate);
  else deps.fail(`${t('cli.agent.unknown', { sub })}\n${usageOf(deps)}`);
}
