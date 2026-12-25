import { newLaunchGuard } from '../contract/launch-guard.js';
import type { SpawnStartup } from '../contract/workspace.js';
import type { CloseOutcome } from './session.js';
import type { SessionView } from './ports.js';
import { newStartup } from './startup.js';

// 重新啟動 of a delegation's or a branch line's CLI, by the user (ADR 0030):
// one rule for both. Which records may ask, and what is written down, is
// each engine's.

/**
 * Makes way for the start. A CLI that is up refuses it, unless it is stuck
 * on a screen before its brief went in (an update menu, one the app doesn't
 * know): it has done no work yet, so its tmux is closed first and made again
 * by the start. `needsUser`: the record says it is waiting for a person.
 * Answers why not, or null.
 */
export async function makeWayForRelaunch(
  ports: { closeChild(sessionId: string, force: boolean): Promise<CloseOutcome> },
  input: { sessionId: string; child: SessionView | null; startup: SpawnStartup | null; needsUser: boolean },
): Promise<string | null> {
  const { child, startup } = input;
  if (!child || !(child.running || child.switching || child.launching)) return null;
  const stuck = input.needsUser && startup?.stage === 'briefing' && !startup.deliveredAt && !child.switching;
  if (!stuck) return 'its CLI is still running';
  const closed = await ports.closeChild(input.sessionId, true);
  return closed.ok ? null : `its CLI could not be ended: ${closed.reason}`;
}

/**
 * The start from the top: each step finds what is already there and moves
 * on. The automatic relaunches already done still count against their cap.
 */
export function startupAgain(startup: SpawnStartup | null, at: string): SpawnStartup {
  return { ...newStartup(at), guard: { ...newLaunchGuard(), relaunches: startup?.guard?.relaunches ?? 0 } };
}
