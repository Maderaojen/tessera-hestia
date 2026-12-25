import type { HostProcessSession } from '../../contract/hostStatus.js';
import { sessionName } from '../../contract/sessionName.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { PaneSessions } from './report.js';

// Which session each tmux pane is: the pane
// root pids from one list-panes a server, matched to the sessions (not
// those in the trash; the host's sessions.panes), each with the title the app shows —
// its name, else its project's (or folder's) name and number. Kept for
// PANES_TTL_MS: panes come and go far more slowly than the page samples,
// so the 2-second sampling costs no tmux call most of the time. Read only
// while the page is open (watch.ts asks only then).

export const PANES_TTL_MS = 30_000;

export type SessionRecord = { id: string; alias: string | null; autoTitle: string | null; cwd: string; sessionNumber: number | null; projectId: string };

export type PaneSessionDeps = {
  /** Pane root pid → session id (ModuleHost sessions.panes). */
  panes: () => Promise<Map<number, string>>;
  sessions: () => Promise<SessionRecord[]>;
  projects: () => Promise<{ id: string; name: string }[]>;
  now?: () => number;
  ttlMs?: number;
};

/** The host's sessions and projects, for createPaneSessions. */
export function hostPaneSessionDeps(host: Pick<ModuleHost, 'sessions' | 'projects'>): PaneSessionDeps {
  return {
    panes: () => host.sessions.panes(),
    sessions: async () => (await host.sessions.list()).map(({ id, alias, autoTitle, cwd, sessionNumber, projectId }) => ({ id, alias, autoTitle, cwd, sessionNumber, projectId })),
    projects: () => host.projects.list(),
  };
}

export function createPaneSessions(deps: PaneSessionDeps): { read(): Promise<PaneSessions>; forget(): void } {
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? PANES_TTL_MS;
  let kept: { at: number; value: Promise<PaneSessions> } | null = null;
  const build = async (): Promise<PaneSessions> => {
    const [panes, sessions, projects] = await Promise.all([deps.panes(), deps.sessions(), deps.projects()]);
    const byId = new Map(sessions.map((session) => [session.id, session]));
    const projectName = new Map(projects.map((project) => [project.id, project.name]));
    const result = new Map<number, HostProcessSession>();
    for (const [pid, sessionId] of panes) {
      const session = byId.get(sessionId);
      if (session) result.set(pid, { id: session.id, title: sessionName(session, projectName.get(session.projectId) ?? null) });
    }
    return result;
  };
  return {
    read() {
      if (!kept || now() - kept.at > ttl) {
        const value = build().catch((error: unknown) => {
          console.error('[host-status] reading the panes failed', error);
          return new Map() as PaneSessions;
        });
        kept = { at: now(), value };
      }
      return kept.value;
    },
    forget() {
      kept = null;
    },
  };
}
