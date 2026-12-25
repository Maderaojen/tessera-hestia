import { appendFile, copyFile, lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { relocatePath } from '../contract/folderMove.js';
import { claudeProjectDirName } from './claude-outside.js';
import type { RelocateConversationsMove } from './types.js';

// Claude Code's conversations and memory after their folder moved (runtime
// capability relocate_conversations; docs/specs/folder-move.md §4, ADR
// 0102 §4). Claude keeps them in <account home>/projects/<folder name>/,
// the name made from the folder's path (claudeProjectDirName: Claude's own
// undocumented rule, observed on 2.1.337 — docs/reference/cli-version-alignment.md).
// After a move the conversations still resume by their id, but Claude
// opens a new, empty folder (and memory/) for the new path; so the whole
// folder is renamed to the new path's name, nothing inside it rewritten:
// a transcript's name is its conversation's id, and the cwd its records
// say is where it really was then (Claude writes the new one on resume).
//
// Which folders: not guessed from their names alone (the rule loses
// information: '/' and '.' both become '-'). The name only narrows it
// down — the rule works one character at a time, so a folder below
// `from` has a name that starts with `from`'s — which keeps a plan from
// reading every transcript of every account; then a folder is the one of
// the path its transcripts record as `cwd` whose name the rule gives — so
// a transcript recorded in a subfolder (a cd during the conversation)
// never stands for its folder. A folder whose transcripts name no folder
// of its name — only its memory/, or conversations a reroot brought in
// from the old root, which record that one — is `from`'s when its name is
// exactly `from`'s.
//
// When the new name's folder is there already (a conversation was started
// at the new path since), the two are merged: nothing overwritten — a file
// or folder whose name is taken is kept beside it with "-moved" before its
// extension (memory/notes.md → memory/notes-moved.md). The memory's index
// (memory/MEMORY.md) is the one exception: Claude reads only that name, so
// the moved one's lines are added after the one there, not kept beside it
// where Claude would never look. One whose new
// name would be past Claude's length limit (it then shortens it with a
// hash of its own) is left where it is and the owner reports
// conversations_name_too_long; resuming by id still works.

/** Past this, Claude Code shortens the folder name its own way (not reproduced). */
const MAX_DIR_NAME = 200;
/** How much of a transcript's start is read for its cwd. */
const HEAD_BYTES = 256 * 1024;

/** The cwds a transcript's first records give (a few: one may be a subfolder). */
async function recordedCwds(file: string): Promise<string[]> {
  let handle;
  try {
    handle = await open(file, 'r');
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    // The last line may be cut off: JSON.parse drops it.
    const cwds = new Set<string>();
    for (const line of lines) {
      if (!line.includes('"cwd"')) continue;
      try {
        const cwd = (JSON.parse(line) as { cwd?: unknown }).cwd;
        if (typeof cwd === 'string' && path.isAbsolute(cwd)) cwds.add(cwd);
      } catch { /* a cut-off or foreign line */ }
    }
    return [...cwds];
  } catch {
    return [];
  } finally {
    await handle?.close();
  }
}

/** The folder a project folder of Claude's is for: a recorded cwd whose name is this folder's; null when none is. */
export async function claudeFolderOf(dir: string): Promise<string | null> {
  const name = path.basename(dir);
  const files = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'));
  for (const file of files) {
    const match = (await recordedCwds(path.join(dir, file.name))).find((cwd) => claudeProjectDirName(cwd) === name);
    if (match) return match;
  }
  return null;
}


const exists = (target: string) => lstat(target).then(() => true, () => false);

/** `name` with "-moved" (then "-moved-2" …) before its extension, free in `dir`. */
async function freeName(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; ; n += 1) {
    const candidate = `${base}-moved${n > 1 ? `-${n}` : ''}${ext}`;
    if (!(await exists(path.join(dir, candidate)))) return candidate;
  }
}

/** Claude's memory index: what it reads of a folder's memory. */
const MEMORY_INDEX = path.join('memory', 'MEMORY.md');

/** Moves everything of `from` into `to`, folders merged, a taken name kept beside it; then removes `from` if it is empty. */
async function mergeInto(from: string, to: string, root = to): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    const there = await lstat(target).catch(() => null);
    if (!there) await rename(source, target);
    else if (entry.isDirectory() && there.isDirectory()) await mergeInto(source, target, root);
    else if (entry.isFile() && there.isFile() && path.relative(root, target) === MEMORY_INDEX) {
      const kept = await readFile(target, 'utf8');
      await appendFile(target, `${kept.endsWith('\n') ? '' : '\n'}\n${await readFile(source, 'utf8')}`);
      await rm(source);
    }
    else await rename(source, path.join(to, await freeName(to, entry.name)));
  }
  await rmdir(from).catch(() => undefined);
}

/**
 * A reroot (docs/plans/project-roots.md B4): no folder moved, a project took
 * another folder as its root, and these conversations (by id) of sessions
 * that were at `from` now start at `to`. `claude --resume <id>` finds one
 * in any folder, but goes on writing it where it is and reads memory by
 * the path (2.1.337, 2.1.353), as Hestia's own lookups do
 * (claudeProjectDirName): so projects/<name>/<id>.jsonl and its <id>/
 * beside it (subagents, tool results) move from `from`'s folder to
 * `to`'s, merged as above (a name taken: "-moved"). The rest of `from`'s
 * folder stays — other conversations, and memory/, which belongs to that
 * folder, maybe another project's. Claude's own undocumented layout
 * (test/compat/conversation-relocation.test.ts). How many conversations
 * move; `write` false only counts.
 */
export async function relocateClaudeConversationIds(ids: readonly string[], from: string, to: string, conversationRoot: string, write: boolean): Promise<number> {
  const source = path.join(conversationRoot, claudeProjectDirName(from));
  const targetName = claudeProjectDirName(to);
  const target = path.join(conversationRoot, targetName);
  if (source === target) return 0;
  const moving: { id: string; entries: string[] }[] = [];
  for (const id of new Set(ids)) {
    // An id is a file name here: nothing that could step out of the folder.
    if (!/^[A-Za-z0-9-]+$/.test(id)) continue;
    const entries = [];
    for (const name of [`${id}.jsonl`, id]) if (await exists(path.join(source, name))) entries.push(name);
    if (entries.length > 0) moving.push({ id, entries });
  }
  if (moving.length === 0 || !write) return moving.length;
  if (targetName.length > MAX_DIR_NAME) throw Object.assign(new Error(`the conversation folder's name would be past ${MAX_DIR_NAME} characters`), { code: 'conversations_name_too_long' });
  await mkdir(target, { recursive: true });
  for (const { entries } of moving) {
    for (const name of entries) {
      const origin = path.join(source, name);
      const at = path.join(target, name);
      const there = await lstat(at).catch(() => null);
      if (!there) await rename(origin, at);
      else if (there.isDirectory() && (await lstat(origin)).isDirectory()) await mergeInto(origin, at);
      else await rename(origin, path.join(target, await freeName(target, name)));
    }
  }
  return moving.length;
}

/**
 * Renames every Claude project folder under `conversationRoot` whose folder
 * moved (`move.from` or below it), merging into one already there; `write` false only
 * counts. How many folders move. A reroot (`move.reroot`, its conversation
 * ids) moves only those conversations (relocateClaudeConversationIds).
 */
export async function relocateClaudeConversations(move: RelocateConversationsMove, conversationRoot: string, write: boolean): Promise<number> {
  if (move.mode === 'reroot') return relocateClaudeConversationIds(move.conversationIds ?? [], move.from, move.to, conversationRoot, write);
  const prefix = claudeProjectDirName(move.from);
  const dirs = (await readdir(conversationRoot, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && (entry.name === prefix || entry.name.startsWith(`${prefix}-`)));
  let count = 0;
  let tooLong = 0;
  for (const dir of dirs) {
    const source = path.join(conversationRoot, dir.name);
    // Exactly `from`'s name and no transcript saying another folder of that name: `from`'s. Its transcripts
    // may record none of its name at all: conversations a reroot brought from the old root (Q-T1560).
    const folder = (await claudeFolderOf(source)) ?? (dir.name === prefix ? move.from : null);
    const moved = folder ? relocatePath(folder, move.from, move.to) : null;
    if (moved === null) continue;
    const name = claudeProjectDirName(moved);
    if (name === dir.name) continue;
    if (name.length > MAX_DIR_NAME) { tooLong += 1; continue; }
    count += 1;
    if (!write) continue;
    const target = path.join(conversationRoot, name);
    if (await exists(target)) await mergeInto(source, target);
    else await rename(source, target);
  }
  // Only when writing: a plan counts what would move.
  if (tooLong > 0 && write) throw Object.assign(new Error(`${tooLong} conversation folder(s) would get a name past ${MAX_DIR_NAME} characters`), { code: 'conversations_name_too_long' });
  return count;
}

/**
 * A reroot's memory (Q-T1559): Claude reads a folder's memory by its path, so
 * after a project took `to` as its root its Claude would start without what
 * it learned at `from`. `from`'s memory/ is copied into `to`'s, `from`'s kept
 * (the old folder may still be someone's): a note whose name is taken there
 * is kept beside it ("-moved"), the index (memory/MEMORY.md) gets the lines
 * it hasn't got. How many notes (the index not counted) are copied; `write`
 * false only counts.
 */
export async function copyClaudeMemory(from: string, to: string, conversationRoot: string, write: boolean): Promise<number> {
  const source = path.join(conversationRoot, claudeProjectDirName(from), 'memory');
  const targetName = claudeProjectDirName(to);
  const target = path.join(conversationRoot, targetName, 'memory');
  if (source === target) return 0;
  const files = (await readdir(source, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile());
  const notes = files.filter((entry) => entry.name !== path.basename(MEMORY_INDEX));
  if (files.length === 0 || !write) return notes.length;
  if (targetName.length > MAX_DIR_NAME) throw Object.assign(new Error(`the conversation folder's name would be past ${MAX_DIR_NAME} characters`), { code: 'conversations_name_too_long' });
  await mkdir(target, { recursive: true });
  for (const entry of files) {
    const origin = path.join(source, entry.name);
    if (entry.name === path.basename(MEMORY_INDEX)) {
      const kept = await readFile(path.join(target, entry.name), 'utf8').catch(() => '');
      const have = new Set(kept.split('\n').map((one) => one.trim()).filter(Boolean));
      const adding = (await readFile(origin, 'utf8')).split('\n').filter((one) => one.trim() && !have.has(one.trim()));
      if (adding.length) await writeFile(path.join(target, entry.name), `${kept}${kept && !kept.endsWith('\n') ? '\n' : ''}${adding.join('\n')}\n`);
      continue;
    }
    const at = (await exists(path.join(target, entry.name))) ? await freeName(target, entry.name) : entry.name;
    await copyFile(origin, path.join(target, at));
  }
  return notes.length;
}
