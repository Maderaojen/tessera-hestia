import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import * as registry from '../registry/index.js';
import { defaultBranch, landedIn } from '../git/landing.js';
import { git, GitError } from '../git/run.js';
import { checkoutOf, currentBranch, headCommit } from '../git/worktree.js';
import { projectRootFor, projectRoots } from '../files/project-roots.js';
import type { SessionWorkspace } from '../contract/index.js';
import { activeTurnPhase, type ManagedSession } from '../records/types.js';
import { activeConversation } from './binding.js';
import { ownedWorktree, type OwnedWorktree } from './worktree-owners.js';

// Which git checkout and branch a session's CLI is working in, for the chat
// header. The CLI can move after it started (Claude's EnterWorktree, a `cd`
// into another checkout), and neither the tmux's folder nor the pane's
// shell knows; the CLI's own transcript does: Claude writes `cwd` on every
// entry, Codex on its session_meta and turn_context lines
// (docs/reference/cli-version-alignment.md). A CLI that records no folder
// (Agy's SQLite store) falls back to the session's folder.
//
// The branch shown is the one the conversation works on, which isn't always
// where its CLI stands: it works in a worktree and cd's back to the main
// checkout to merge and deploy (「切換對話之後會顯示對應的 worktree 的
// branch」, 2026-11-06). First the worktree made for it — a ticket's, the
// ledger module's answer (worktree-owners.ts), shown from its first moment,
// before any commit — then the newest linked worktree it was in or changed
// a file in (Claude's Edit/Write/MultiEdit/NotebookEdit; files changed from
// the shell only show as its cwd), workingWorktree below. Once that
// worktree's work has landed (git/landing.ts: the default branch here or
// on GitHub as last fetched, ADR 0085) with nothing left uncommitted, or
// it is gone, the CLI's folder again (「合併後退回顯示 main」).

// Re-checked this often per session: a branch can change with nothing
// written to the transcript (a checkout in another terminal).
export const WORKSPACE_REFRESH_MS = 5_000;
// A session sitting idle whose transcript hasn't changed is looked at this
// often instead (ADR 0048: about a third of a poll pass's processes were
// git, every 5 s for every session); a branch changed in another terminal
// shows within a minute.
export const WORKSPACE_IDLE_REFRESH_MS = 60_000;
// How far back from the end of the transcript to look for a folder. A
// single entry (a long tool result) can be bigger than this; then the
// folder last found is kept.
const TAIL_BYTES = 512 * 1024;

const lastChecked = new Map<string, number>();
// The transcript as it was at the last look (size and time), per session.
const lastStamp = new Map<string, string>();

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
// This many distinct folders from the transcript's end are weighed, at
// most: each one costs a git read.
const PLACES_KEPT = 6;

/** A folder the conversation was in (`cwd`) or changed a file in (`edit`). */
export type RecordedPlace = { folder: string; kind: 'cwd' | 'edit' };
type RecordedPlaces = { cwd: string | null; places: RecordedPlace[] };

function editedFiles(entry: { message?: { content?: unknown } }): string[] {
  const content = entry.message?.content;
  if (!Array.isArray(content)) return [];
  const files: string[] = [];
  for (const part of content as { type?: unknown; name?: unknown; input?: { file_path?: unknown; notebook_path?: unknown } }[]) {
    if (part?.type !== 'tool_use' || typeof part.name !== 'string' || !EDIT_TOOLS.has(part.name)) continue;
    const file = part.input?.file_path ?? part.input?.notebook_path;
    if (typeof file === 'string' && file.startsWith('/')) files.push(file);
  }
  return files;
}

/**
 * From the transcript's end: the folder its last entry naming one records,
 * and the distinct folders it was in or changed a file in, newest first
 * (an entry's edits before its own `cwd`).
 */
export async function lastRecordedPlaces(file: string): Promise<RecordedPlaces> {
  const found: RecordedPlaces = { cwd: null, places: [] };
  const add = (folder: string, kind: RecordedPlace['kind']) => {
    const same = found.places.find((place) => place.folder === folder);
    if (same) return;
    if (found.places.length < PLACES_KEPT) found.places.push({ folder, kind });
  };
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n');
    // The first line is cut off unless the read began at the start.
    if (start > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0 && found.places.length < PLACES_KEPT; i -= 1) {
      const line = lines[i];
      if (!line.includes('"cwd"')) continue;
      try {
        const entry = JSON.parse(line) as { cwd?: unknown; payload?: { cwd?: unknown }; message?: { content?: unknown } };
        if (line.includes('"tool_use"')) for (const edited of editedFiles(entry).reverse()) add(path.dirname(edited), 'edit');
        const cwd = typeof entry.cwd === 'string' ? entry.cwd : entry.payload?.cwd;
        if (typeof cwd === 'string' && cwd.startsWith('/')) {
          found.cwd ??= cwd;
          add(cwd, 'cwd');
        }
      } catch {
        // A line still being written; an earlier one will do.
      }
    }
    return found;
  } catch {
    return found;
  } finally {
    await handle?.close();
  }
}

/** The folder the transcript's last entry that names one records, or null. */
export async function lastRecordedCwd(file: string): Promise<string | null> {
  return (await lastRecordedPlaces(file)).cwd;
}

/**
 * The checkout `dir` is in; null when it isn't in one (or is gone).
 * undefined when git couldn't answer (timed out, missing): nothing known.
 */
export async function readWorkspace(dir: string): Promise<SessionWorkspace | null | undefined> {
  try {
    const checkout = await checkoutOf(dir);
    if (!checkout) return null;
    const { root, gitDir, commonDir } = checkout;
    const branch = await currentBranch(root);
    return {
      root,
      branch,
      linkedWorktree: gitDir !== commonDir,
      defaultBranch: branch !== null && branch === await defaultBranch(root),
    };
  } catch (error) {
    if (error instanceof GitError && (error.kind === 'timeout' || error.kind === 'unavailable')) return undefined;
    return null;
  }
}

/**
 * A linked worktree whose work has landed (git/landing.ts) with nothing
 * uncommitted. `baseCommit` given (a worktree made for the session): one
 * with no commit since is still being worked on; without it, a worktree
 * with nothing of its own counts as done. The main checkout never is.
 */
async function mergedWorktree(workspace: SessionWorkspace, baseCommit?: string | null): Promise<boolean> {
  if (!workspace.linkedWorktree || workspace.defaultBranch) return false;
  try {
    const head = await headCommit(workspace.root);
    if (!head || (baseCommit !== undefined && head === baseCommit)) return false;
    if (!(await landedIn(workspace.root, head))) return false;
    return (await git(workspace.root, ['status', '--porcelain'])).trim() === '';
  } catch {
    return false;
  }
}

/** The worktree made for the session (worktree-owners.ts) while it is there and its work hasn't landed; null otherwise, undefined when git couldn't answer. */
export async function ownWorktree(owned: OwnedWorktree | null): Promise<{ dir: string; read: SessionWorkspace } | null | undefined> {
  if (!owned || !(await stat(owned.path).then((st) => st.isDirectory(), () => false))) return null;
  const read = await readWorkspace(owned.path);
  if (read === undefined) return undefined;
  if (!read?.linkedWorktree) return null;
  return (await mergedWorktree(read, owned.baseCommit)) ? null : { dir: owned.path, read };
}

/**
 * The worktree the conversation works on, newest place first: a linked
 * worktree still there and not merged is it; one merged or gone, or a file
 * changed in the main checkout, ends the search (null: the CLI's folder);
 * the main checkout merely stood in (to merge, to deploy) and folders in
 * no repo are passed over. undefined when git couldn't answer.
 */
export async function workingWorktree(places: readonly RecordedPlace[]): Promise<{ dir: string; read: SessionWorkspace } | null | undefined> {
  for (const { folder, kind } of places) {
    // Gone: a worktree removed once merged — or a folder deleted inside one.
    if (!(await stat(folder).then((st) => st.isDirectory(), () => false))) return null;
    const read = await readWorkspace(folder);
    if (read === undefined) return undefined;
    if (read === null) continue;
    if (!read.linkedWorktree) {
      if (kind === 'edit') return null;
      continue;
    }
    return (await mergedWorktree(read)) ? null : { dir: folder, read };
  }
  return null;
}

function sameWorkspace(a: SessionWorkspace | null | undefined, b: SessionWorkspace | null): boolean {
  if (!a || !b) return (a ?? null) === b;
  return a.root === b.root && a.branch === b.branch && a.linkedWorktree === b.linkedWorktree && a.defaultBranch === b.defaultBranch
    && (a.projectRoot ?? null) === (b.projectRoot ?? null) && (a.projectRoot !== undefined) === (b.projectRoot !== undefined);
}

/**
 * The project root the git view reads `dir`'s checkout under (ADR 0061,
 * files/project-roots.ts); null when none holds it, or git couldn't list.
 */
export async function sessionProjectRoot(projectId: string, dir: string, checkout: string): Promise<string | null> {
  try {
    return await projectRootFor(await projectRoots(projectId), dir, checkout);
  } catch {
    return null;
  }
}

/**
 * Looks again at most every WORKSPACE_REFRESH_MS, or WORKSPACE_IDLE_REFRESH_MS
 * while the session is idle and its transcript unchanged; writes only a change.
 */
export async function refreshWorkspace(session: ManagedSession, now: number = Date.now()): Promise<void> {
  if (session.status === 'dead') return;
  const since = now - (lastChecked.get(session.id) ?? -Infinity);
  if (since < WORKSPACE_REFRESH_MS) return;
  const file = activeConversation(session)?.transcript.file;
  const stamp = file ? await stat(file).then((st) => `${st.size}:${st.mtimeMs}`, () => 'missing') : 'none';
  const quiet = activeTurnPhase(session) === 'idle' && stamp === lastStamp.get(session.id);
  if (quiet && since < WORKSPACE_IDLE_REFRESH_MS) return;
  lastChecked.set(session.id, now);
  lastStamp.set(session.id, stamp);
  // Before the transcript names a folder the CLI is where it was launched,
  // the session's folder; once it has, an entry too big to read back keeps
  // the checkout last seen.
  const recorded = file?.endsWith('.jsonl') ? await lastRecordedPlaces(file) : { cwd: null, places: [] };
  const owned = await ownWorktree(await ownedWorktree(session.id));
  if (owned === undefined) return;
  const working = owned ?? await workingWorktree(recorded.places);
  if (working === undefined) return;
  const dir = working?.dir ?? recorded.cwd ?? (file ? session.workspace?.root : undefined) ?? session.cwd;
  const read = working ? working.read : await readWorkspace(dir);
  if (read === undefined) return;
  // Where the git view reads it, worked out here so no screen guesses (ADR 0061).
  const workspace = read && { ...read, projectRoot: await sessionProjectRoot(session.projectId, dir, read.root) };
  if (sameWorkspace(session.workspace, workspace)) return;
  await registry.updateSession(session.id, { workspace });
}

export function __resetWorkspaceChecksForTests(): void {
  lastChecked.clear();
  lastStamp.clear();
}
