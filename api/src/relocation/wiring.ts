import path from 'node:path';
import { API_DIR, HOST_PATHS, maderaHome, HOME, STATE_DIR } from '../config.js';
import { relocatePath, type FolderMoveBusySession } from '../contract/folderMove.js';
import { sessionName } from '../contract/sessionName.js';
import { listSourceAccounts } from '../accounts/registry.js';
import { delegation } from '../delegation/wiring.js';
import { folderShortcuts } from '../files/folder-shortcuts.js';
import { fork } from '../fork/wiring.js';
import { relocateWorktrees } from '../git/worktree-relocate.js';
import { getProject, relocateProjectPaths, rerootProject } from '../project-store/index.js';
import { listSessions, relocateSessionPaths, rerootSessionPaths } from '../registry/index.js';
import { runtimeDrivers } from '../runtimes/index.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import type { ManagedSession } from '../records/types.js';
import { createRelocation, pathOwner, RelocationError, type PathMap, type PathOwner } from './index.js';
import { createFolderMover } from './mover.js';

// The host's one relocation (index.ts) and the core's owners of paths, each the store that keeps the data —
// this file only lists them. A module's own come through
// ModuleHost.paths.onRelocate. History (session events, the dialogue
// archive, the CLIs' event files, the ledger's events and turns) is what
// happened where, and has no owner. The launch settings files
// (launch-settings/) hold Hestia's own hook commands, not folders: none
// either.

export const relocation = createRelocation({ dir: path.join(STATE_DIR, 'folder-moves') });

/** A whole folder moved or relinked: checked, renamed, then every owner (mover.ts). */
export const folderMover = createFolderMover({ relocation, home: HOME, ownFolders: () => ownFolders(), busy: (folder) => sessionsBusyIn(folder) });

/** The owners a reroot runs too (relocation/index.ts PathOwner modes): the project, its sessions, their conversations (and memory:<runtime>, a reroot's only). */
const ALL_MODES = ['move', 'relink', 'reroot'] as const;

/** Every account home of a runtime that moves conversations, by its conversation folder, once each. */
async function conversationRoots(driver: RuntimeDriver): Promise<string[]> {
  const { accounts } = await listSourceAccounts();
  const roots = accounts
    .filter((account) => account.runtimeId === driver.runtimeId && path.isAbsolute(account.home))
    .map((account) => account.conversationRoot ?? path.join(account.home, driver.accountHome?.conversationSubdir ?? ''));
  return [...new Set([driver.nativeLocations().conversationRoot, ...roots])];
}

/** `conversations:<runtime>`: its conversations in every account's home (runtime capability relocate_conversations). */
function conversationsOwner(driver: RuntimeDriver & Required<Pick<RuntimeDriver, 'relocateConversations'>>): PathOwner {
  return pathOwner(`conversations:${driver.runtimeId}`, async (_map: PathMap, write, move) => {
    // A reroot: only this runtime's conversations of the sessions that came along.
    const ids = move.reroot?.conversations.filter((conversation) => conversation.runtimeId === driver.runtimeId).map((conversation) => conversation.id);
    if (move.mode === 'reroot' && !ids?.length) return 0;
    const told = { mode: move.mode, from: move.from, to: move.to, ...(ids ? { conversationIds: ids } : {}) };
    let count = 0;
    const failed: string[] = [];
    // One account's folder failing leaves the others moved.
    for (const root of await conversationRoots(driver)) {
      try {
        count += await driver.relocateConversations(told, root, write);
      } catch (error) {
        console.error(`[relocation] conversations of ${driver.runtimeId} in ${root} not moved`, error);
        failed.push((error as { code?: string }).code ?? 'conversations_failed');
      }
    }
    if (failed.length > 0) throw new RelocationError(failed[0]!, `${failed.length} account folder(s) not moved`);
    return count;
  }, ALL_MODES);
}


/**
 * `memory:<runtime>`: a reroot copies its memory kept by folder to the new root, in every account's home
 * (runtime capability copyMemory, Q-T1559); a move takes it along with the conversations' folder already.
 */
function memoryOwner(driver: RuntimeDriver & Required<Pick<RuntimeDriver, 'copyMemory'>>): PathOwner {
  return pathOwner(`memory:${driver.runtimeId}`, async (_map: PathMap, write, move) => {
    let count = 0;
    const failed: string[] = [];
    for (const root of await conversationRoots(driver)) {
      try {
        count += await driver.copyMemory(move.from, move.to, root, write);
      } catch (error) {
        console.error(`[relocation] memory of ${driver.runtimeId} in ${root} not copied`, error);
        failed.push((error as { code?: string }).code ?? 'memory_failed');
      }
    }
    if (failed.length > 0) throw new RelocationError(failed[0]!, `${failed.length} account folder(s) not copied`);
    return count;
  }, ['reroot']);
}

/** The core's owners, in the order a move runs them. Called once at startup (main.ts). */
export function corePathOwners(): PathOwner[] {
  return [
    pathOwner('projects', (map, write, move) => (move.reroot ? rerootProject(move.reroot.projectId, move.from, move.to, write) : relocateProjectPaths(map, write)), ALL_MODES),
    pathOwner('sessions', (map, write, move) => (move.reroot ? rerootSessionPaths(move.reroot.sessionIds, move.from, move.to, write) : relocateSessionPaths(map, write)), ALL_MODES),
    pathOwner('folder-pins', (map, write) => folderShortcuts().relocate(map, write)),
    pathOwner('branch-lines', (map, write) => fork.relocate(map, write)),
    pathOwner('delegations', (map, write) => delegation.relocate(map, write)),
    pathOwner('git-worktrees', (map, write, move) => relocateWorktrees(map, write, move)),
    ...runtimeDrivers().flatMap((driver) => (driver.relocateConversations ? [conversationsOwner(driver as Parameters<typeof conversationsOwner>[0])] : [])),
    ...runtimeDrivers().flatMap((driver) => (driver.copyMemory ? [memoryOwner(driver as Parameters<typeof memoryOwner>[0])] : [])),
  ];
}

export function registerCorePathOwners(): void {
  for (const owner of corePathOwners()) relocation.register(owner);
}

/** The sessions whose tmux is still open in `folder` (or below): a move waits for them (§1). */
export function sessionsBusyIn(folder: string): Promise<FolderMoveBusySession[]> {
  return sessionsBusyWhere((session) => relocatePath(session.cwd, folder, folder) !== null);
}

/** The sessions whose tmux is still open, of those `which` picks (a reroot's: its project's at the old root), as a refusal lists them. */
export async function sessionsBusyWhere(which: (session: ManagedSession) => boolean): Promise<FolderMoveBusySession[]> {
  const busy: FolderMoveBusySession[] = [];
  for (const session of await listSessions()) {
    if (session.status === 'dead' || !which(session)) continue;
    const title = sessionName(session, (await getProject(session.projectId))?.name ?? null);
    busy.push({ sessionId: session.id, title, cwd: session.cwd });
  }
  return busy;
}

/** Hestia's own folders, never moved: its program, its state, its CLIs' and accounts' homes (§6). */
export function ownFolders(): string[] {
  return [...new Set([
    path.dirname(API_DIR), STATE_DIR, HOST_PATHS.dialogueRoot, HOST_PATHS.userBinDir, maderaHome(process.env, HOME),
    HOST_PATHS.providerHomes.claude, HOST_PATHS.providerHomes.codex, HOST_PATHS.worktreesFallbackDir,
  ].filter((folder) => path.isAbsolute(folder)))];
}
