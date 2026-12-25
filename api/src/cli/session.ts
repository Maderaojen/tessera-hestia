// `hestia session find`: the 工作階段 (a row of the app's sidebar, one tmux
// Hestia manages) whose name has every word given, one per line — its id,
// name, project and state — so an LLM told about "that session" can go from
// its name to its id and read it with `hestia conversation show --session
// <id>` (docs/reference/terminology.md: a CLI's own session is a
// conversation, not a 工作階段).
//
//   hestia session find <words…>
//   hestia session send <id> (--text <words> | --file <file>)
//
// `send` passes a message to another 工作階段's CLI from the one it runs in
// (傳話): the backend queues it and types one
// line pointing at it into the other CLI once that is idle, marked as not
// typed by the user. Two sessions going back and forth on their own are
// stopped after a few rounds (relay_limit), the user told.
//
// The name is the one the app shows (sessionDisplay.ts sessionDisplayName):
// the user's alias, else the one made from its turns, else `<project> #<n>`.
// Words match it or its project's name, ignoring case.
import { usageNamed } from './usage.js';
import type { ProjectDto } from '../contract/projects.js';
import type { SessionMessageAnswer } from '../contract/sessionMention.js';
import type { SessionDto } from '../contract/sessions.js';
import { t, type MessageKey } from '../i18n/index.js';
import { lastSegment, sessionName, type SessionNamed } from '../contract/sessionName.js';

export type SessionDeps = {
  api<T>(route: string, init?: { method?: string; body?: unknown }): Promise<T>;
  /** This tmux's name, when run inside one (send's sender). */
  tmuxName?(): string | null;
  readFile?(file: string): Promise<string>;
  fail(message: string): never;
  log(text: string): void;
  // The name this install's command goes by (hestia-dev for dev).
  commandName: string;
  // The usage a wrong call is shown: `hestia agent`'s when it runs these (agent.ts).
  usage?: string;
};

const usageOf = (deps: SessionDeps) => usageNamed(deps.usage ?? SESSION_USAGE, deps.commandName);

export const SESSION_STATE_WORDS: Record<SessionDto['activity'], MessageKey> = {
  ended: 'cli.session.stateEnded',
  starting: 'cli.session.stateStarting',
  not_started: 'cli.session.stateNotStarted',
  awaiting_approval: 'cli.session.stateAwaitingApproval',
  stalled: 'cli.session.stateStalled',
  busy: 'cli.session.stateBusy',
  idle: 'cli.session.stateIdle',
};

export const SESSION_USAGE = 'usage: hestia session find <words…> | hestia session send <id> (--text <words> | --file <file>)';

type Listed = SessionNamed & Pick<SessionDto, 'id' | 'projectId' | 'activity'> & Partial<Pick<SessionDto, 'lastActivityAt'>>;

/** The sessions whose name or project has every one of `words`, most recently active first. */
export function findSessions(sessions: readonly Listed[], projects: readonly Pick<ProjectDto, 'id' | 'name'>[], words: readonly string[]) {
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const wanted = words.map((word) => word.toLowerCase()).filter(Boolean);
  return sessions
    .map((session) => {
      const project = projectNames.get(session.projectId) ?? null;
      return { session, name: sessionName(session, project), project };
    })
    .filter(({ name, project }) => {
      const text = [name, project ?? ''].join('\n').toLowerCase();
      return wanted.every((word) => text.includes(word));
    })
    .sort((a, b) => (b.session.lastActivityAt ?? '').localeCompare(a.session.lastActivityAt ?? ''));
}

/** `send`'s arguments: the session's id, and the message given exactly one way; a string says what's wrong. */
export function parseSendArgs(args: readonly string[]): { to: string; text: string } | { to: string; file: string } | string {
  const [to, ...rest] = args;
  if (!to || to.startsWith('--')) return 'give the session id first';
  let text: string | null = null;
  let file: string | null = null;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    const value = rest[index + 1];
    if ((arg === '--text' || arg === '--file') && value !== undefined) {
      if (arg === '--text') text = value;
      else file = value;
      index += 1;
    } else {
      return `unknown option ${arg}`;
    }
  }
  if ((text === null) === (file === null)) return 'give the message with exactly one of --text or --file';
  return text !== null ? { to, text } : { to, file: file! };
}

async function send(args: string[], deps: SessionDeps): Promise<void> {
  const parsed = parseSendArgs(args);
  if (typeof parsed === 'string') deps.fail(`${parsed}\n${usageOf(deps)}`);
  const name = deps.tmuxName?.() ?? null;
  const sessions = await deps.api<(Listed & { tmuxName?: string })[]>('/sessions');
  const own = name ? sessions.find((session) => session.tmuxName === name) : undefined;
  if (!own) deps.fail(t('cli.session.sendNotInSession'));
  const text = 'text' in parsed ? parsed.text : await (deps.readFile ?? (() => Promise.reject(new Error('no file reader'))))(parsed.file);
  const sent = await deps.api<SessionMessageAnswer>('/session-mention/messages', { method: 'POST', body: { fromSessionId: own.id, toSessionId: parsed.to, text } });
  const target = sessions.find((session) => session.id === parsed.to);
  // Sent again (ADR 0123): the one queued already, not a second.
  deps.log(t(sent?.already ? 'cli.session.sentAlready' : 'cli.session.sent', { name: target ? sessionName(target, null) : parsed.to }));
}

export async function sessionCommand(args: string[], deps: SessionDeps): Promise<void> {
  const [sub, ...words] = args;
  if (sub === 'send') {
    await send(words, deps);
    return;
  }
  if (sub !== 'find' || words.length === 0 || words.some((word) => word.startsWith('--'))) deps.fail(usageOf(deps));
  const [sessions, { projects }] = await Promise.all([
    deps.api<Listed[]>('/sessions'),
    deps.api<{ projects: Pick<ProjectDto, 'id' | 'name'>[] }>('/projects'),
  ]);
  const found = findSessions(sessions, projects, words);
  if (found.length === 0) {
    deps.log(t('cli.session.none', { words: words.join(' ') }));
    return;
  }
  for (const { session, name, project } of found) {
    deps.log(t('cli.session.line', { id: session.id, name, project: project ?? lastSegment(session.cwd), state: t(SESSION_STATE_WORDS[session.activity] ?? 'cli.session.stateIdle') }));
  }
  deps.log(t('cli.session.next', { show: `${deps.commandName} agent read ${found[0]!.session.id}` }));
}
