import type { SessionDto } from './sessions.js';

// The name the app shows for a 工作階段 (the web's sessionDisplay.ts
// sessionDisplayName): the user's alias, else the one made from its turns,
// else `<project> #<n>`. Said by `hestia session find`, by the module
// host's sessions.title, and by the modules that name sessions themselves.

/** What the name is made from. */
export type SessionNamed = Pick<SessionDto, 'cwd' | 'alias'> & Partial<Pick<SessionDto, 'autoTitle'>> & { sessionNumber?: number | null };

/** A folder's own name: the project's when it has none. */
export const lastSegment = (cwd: string): string => cwd.split('/').filter(Boolean).at(-1) ?? cwd;

/** The name the app shows for `session`, as the sidebar does. */
export function sessionName(session: SessionNamed, projectName: string | null): string {
  return session.alias || session.autoTitle || `${projectName || lastSegment(session.cwd)} #${session.sessionNumber ?? 1}`;
}
