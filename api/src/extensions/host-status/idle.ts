import type { HostSessionUsage } from '../../contract/hostStatus.js';
import { IDLE_SESSION_ACTIVITY_MAX, IDLE_SESSION_HISTORY_DAYS, type IdleSession, type IdleSessionsReport, type OpenThread, type SessionNaming } from '../../contract/hostStatusUsage.js';
import type { ModuleHost, ModuleOpenTicket, ModuleSession, ModuleSpawnedWork } from '../../module-host/types.js';

// 工作階段 (Q-T1428): every open session —
// its tmux alive on this host (the host's sessions.panes) — with when it
// last did anything, its programs' memory and CPU now (the host's process
// list read once, report.ts sessionUsage, through the sampler's glance:
// no sampling started), and when its turns finished over the last two
// weeks (its stored turns; the app sorts them into its own days), and what
// it has that isn't finished (§6a, Q-T1410: openThreads below). Closing
// is the core's own close (POST /sessions/:id/close), called by the app
// per session: nothing here changes anything.

const DAY_MS = 24 * 60 * 60_000;

export type IdleSessionsDeps = {
  sessions: () => Promise<ModuleSession[]>;
  /** The sessions whose tmux is alive (their panes). */
  open: () => Promise<Set<string>>;
  projects: () => Promise<{ id: string; name: string }[]>;
  /** The provider of its active conversation. */
  provider: (id: string) => Promise<string | null>;
  /** Its finished turns' times, oldest first (the newest `count`). */
  turnTimes: (id: string, count: number) => Promise<(string | null)[]>;
  /** Each session's programs now; null when they couldn't be read. */
  usage: () => Promise<HostSessionUsage[] | null>;
  /** What each session has that isn't finished, by its id (openThreads). */
  threads: () => Promise<ReadonlyMap<string, OpenThread[]>>;
  now?: () => number;
};

/** The host's own, for idleSessionsReport. */
export function hostIdleDeps(host: Pick<ModuleHost, 'sessions' | 'projects' | 'tickets'>, usage: IdleSessionsDeps['usage']): IdleSessionsDeps {
  return {
    sessions: () => host.sessions.list(),
    open: async () => new Set((await host.sessions.panes()).values()),
    projects: () => host.projects.list(),
    provider: async (id) => (await host.sessions.identity(id))?.provider ?? null,
    turnTimes: async (id, count) => (await host.sessions.recentTurns(id, count)).map((turn) => turn.at),
    usage,
    threads: async () => openThreads(...await Promise.all([host.tickets.open(), host.sessions.spawnedWork?.() ?? []])),
  };
}

const WAITS_ORDER: readonly OpenThread['waits'][] = ['you', 'ai', 'host', 'later'];

/**
 * What each session has that isn't finished: the tickets that belong to it,
 * and the delegations and branch lines on both of their ends (who handed
 * the work out waits for it, who does it has it to do). The person's move
 * first.
 */
export function openThreads(tickets: readonly ModuleOpenTicket[], spawned: readonly ModuleSpawnedWork[]): Map<string, OpenThread[]> {
  const bySession = new Map<string, OpenThread[]>();
  const add = (sessionId: string | null, thread: OpenThread) => {
    if (sessionId) bySession.set(sessionId, [...(bySession.get(sessionId) ?? []), thread]);
  };
  for (const { id, title, ref, project, session, waits } of tickets) add(session, { kind: 'ticket', id, title, ref, projectId: project, waits });
  for (const { kind, id, title, parentSessionId, childSessionId, waits } of spawned) {
    for (const end of new Set([parentSessionId, childSessionId])) add(end, { kind, id, title, ref: null, projectId: null, waits });
  }
  for (const threads of bySession.values()) threads.sort((a, b) => WAITS_ORDER.indexOf(a.waits) - WAITS_ORDER.indexOf(b.waits));
  return bySession;
}

/** What the app titles a session by; no number for one without (an older record). */
export function namingOf(session: { alias: string | null; autoTitle: string | null; sessionNumber: number | null; cwd: string }): SessionNaming {
  return { alias: session.alias, autoTitle: session.autoTitle, cwd: session.cwd, ...(session.sessionNumber !== null ? { sessionNumber: session.sessionNumber } : {}) };
}

/** The times within the days shown, newest first, at most IDLE_SESSION_ACTIVITY_MAX. */
export function recentActivity(times: readonly (string | null)[], lastActivityAt: string, now: number): string[] {
  const since = now - (IDLE_SESSION_HISTORY_DAYS + 1) * DAY_MS;
  const kept = new Set<string>();
  for (const at of [...times, lastActivityAt]) {
    if (!at) continue;
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && ms >= since && ms <= now + DAY_MS) kept.add(at);
  }
  return [...kept].sort((a, b) => Date.parse(b) - Date.parse(a)).slice(0, IDLE_SESSION_ACTIVITY_MAX);
}

export async function idleSessionsReport(deps: IdleSessionsDeps): Promise<IdleSessionsReport> {
  const now = deps.now?.() ?? Date.now();
  const [sessions, open, projects, usage, threads] = await Promise.all([
    deps.sessions(), deps.open(), deps.projects(), deps.usage().catch(() => null),
    deps.threads().catch((error: unknown) => { console.error('[host-status] reading what each session has left failed', error); return null; }),
  ]);
  const projectName = new Map(projects.map((project) => [project.id, project.name]));
  const usageOf = new Map((usage ?? []).map((entry) => [entry.id, entry]));
  const rows = await Promise.all(sessions.filter((session) => open.has(session.id)).map(async (session): Promise<IdleSession> => {
    const [provider, times] = await Promise.all([deps.provider(session.id).catch(() => null), deps.turnTimes(session.id, IDLE_SESSION_ACTIVITY_MAX).catch(() => [])]);
    const used = usageOf.get(session.id);
    return {
      id: session.id,
      naming: namingOf(session),
      projectId: session.projectId,
      projectName: projectName.get(session.projectId) ?? null,
      provider,
      lastActivityAt: session.lastActivityAt,
      replying: session.replying,
      // A session whose programs were read but has none (its pane gone meanwhile) holds nothing.
      memoryBytes: usage ? used?.memoryBytes ?? 0 : null,
      cpuPercent: usage ? used?.cpuPercent ?? null : null,
      activityAt: recentActivity(times, session.lastActivityAt, now),
      threads: threads ? threads.get(session.id) ?? [] : null,
    };
  }));
  return { version: 1, at: new Date(now).toISOString(), usage: usage !== null, sessions: rows };
}
