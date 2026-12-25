import type { Response } from 'express';
import { sendError } from '../http/errors.js';
import * as registry from '../registry/index.js';
import type { ManagedSession } from '../records/types.js';

/** The session a call names; null once 404 was answered because there is none. */
export async function requireSession(res: Response, id: unknown): Promise<ManagedSession | null> {
  const session = await registry.getSession(String(id));
  if (session) return session;
  sendError(res, 404, 'not_found', 'not found');
  return null;
}

/** Whether the session has a CLI running; false once 409 was answered. `purpose`: what it was wanted for ("read"). */
export function requireRunning(res: Response, session: ManagedSession, purpose: string): boolean {
  if (session.provider && session.status !== 'dead') return true;
  sendError(res, 409, 'no_running_cli', `no running CLI to ${purpose} (status: ${session.status})`, { status: session.status });
  return false;
}
