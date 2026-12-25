import type { Request } from 'express';
import { isLocalToolRequest, sessionAccountForRequest } from '../auth/index.js';
import { recordSessionEvent } from '../records/session-events.js';
import type { TransitionResult } from '../services/transitions.js';

// Who an HTTP request came from, for the session event log: the hestia
// command on this machine (its local token, auth.ts isLocalToolRequest —
// never a login that happens to be named `cli`), or the app as the
// signed-in user.
function requester(req: Request): { source: 'app' | 'cli'; actor?: string } {
  const account = sessionAccountForRequest(req);
  if (!account) return isLocalToolRequest(req) ? { source: 'cli' } : { source: 'app' };
  return account.username ? { source: 'app', actor: account.username } : { source: 'app' };
}

export function recordRequestEvent(req: Request, sessionId: string, action: string, result: string, detail?: Record<string, unknown>): Promise<void> {
  return recordSessionEvent({ sessionId, action, result, ...requester(req), ...(detail ? { detail } : {}) });
}

/** A transition's outcome as the event log words it: 'ok', or the refusal's code. */
export function transitionOutcome(result: TransitionResult): string {
  return result.ok ? 'ok' : result.code;
}
