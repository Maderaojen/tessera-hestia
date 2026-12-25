import { DELEGATION_TERMINAL_STATUSES, type Delegation } from '../contract/delegation.js';
import type { Fork } from '../contract/fork.js';
import * as registry from '../registry/index.js';
import { spawnedRecords } from '../spawn/records.js';
import { isTrashed, type ManagedSession } from '../records/types.js';
import type { ModuleSpawnedWork } from './types.js';

// The delegations not over and the branch lines whose own worktree isn't
// merged yet (ModuleHost.sessions.spawnedWork), with the sessions on either
// end. A branch line working in a shared folder has nothing of its own to
// lose, and one whose worktree is merged or unchanged is `closable`
// (spawn/closable.ts): neither is listed. Nor is one whose session is gone.

export function spawnedWorkOf(delegations: readonly Delegation[], forks: readonly Fork[], sessions: readonly Pick<ManagedSession, 'id' | 'closable'>[]): ModuleSpawnedWork[] {
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  return [
    ...delegations.filter((one) => !DELEGATION_TERMINAL_STATUSES.includes(one.state)).map((one): ModuleSpawnedWork => ({
      kind: 'delegation', id: one.id, title: one.title, parentSessionId: one.parentSessionId, childSessionId: one.childSessionId,
      waits: one.state === 'proposed' || one.state === 'needs_attention' || one.state === 'delivered' ? 'you' : 'ai',
    })),
    ...forks.filter((one) => {
      const child = sessionById.get(one.childSessionId);
      return !!child && !child.closable && !one.closedAt && one.workspace.isolation === 'worktree' && !!one.workspace.worktree && !one.workspace.removedAt;
    }).map((one): ModuleSpawnedWork => ({
      kind: 'branch', id: one.id, title: one.title, parentSessionId: one.origin.sessionId, childSessionId: one.childSessionId, waits: 'ai',
    })),
  ];
}

export async function readSpawnedWork(): Promise<ModuleSpawnedWork[]> {
  const records = spawnedRecords();
  const [delegations, forks, sessions] = await Promise.all([records.delegations(), records.forks(), registry.listSessions()]);
  return spawnedWorkOf(delegations, forks, sessions.filter((session) => !isTrashed(session)));
}
