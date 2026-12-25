import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Answers from git kept until what they were read from changes (Q-T1003:
// the dev backend started about ten git processes a second, most of them
// asking a dozen sessions' same few questions again — which branch is the
// default one, which the main checkout has out, whether a commit has
// landed). A kept answer is stamped with the files git itself reads to
// give it, as gitrepository-layout(5) documents them: HEAD, a branch's
// loose ref file, packed-refs, config. Git replaces each of those through
// a lock file and a rename, never in place, so any change gives the file a
// new inode; a stamp of (inode, mtime, size) that still matches means git
// would answer the same. Whatever can't be stamped (no `.git` found, a repo
// on the reftable ref store, which keeps no such files) is asked of git
// every time, as before. An answer about commit ids alone (whether one
// commit has another) never changes and is kept without a stamp. The
// table they are kept in is kept-answers.ts.

/**
 * Where a folder's repo keeps its files: its own git dir (a linked
 * worktree's under the main one) and the shared one; `dotGit` the `.git`
 * they were found from, and its inode.
 */
export type GitDirs = { gitDir: string; commonDir: string; dotGit: string; dotGitIno: number };

const dirsOf = async (dotGit: string): Promise<GitDirs | null> => {
  const st = await stat(dotGit).catch(() => null);
  if (!st) return null;
  if (st.isDirectory()) return { gitDir: dotGit, commonDir: dotGit, dotGit, dotGitIno: st.ino };
  // A linked worktree's `.git` file: `gitdir: <its git dir>`; that dir's
  // `commondir` names the shared one (relative to it).
  const pointer = /^gitdir: (.+)$/m.exec(await readFile(dotGit, 'utf8').catch(() => ''))?.[1]?.trim();
  if (!pointer) return null;
  const gitDir = path.resolve(path.dirname(dotGit), pointer);
  const common = (await readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => '')).trim();
  return { gitDir, commonDir: common ? path.resolve(gitDir, common) : gitDir, dotGit, dotGitIno: st.ino };
};

/** The git dirs of the work tree `dir` is in, found as git finds them (the nearest `.git` up from it); null when none, or the repo keeps its refs in reftable. */
export async function gitDirsOf(dir: string): Promise<GitDirs | null> {
  let at = path.resolve(dir);
  for (;;) {
    const found = await dirsOf(path.join(at, '.git'));
    if (found) {
      if (await stat(path.join(found.commonDir, 'reftable')).then(() => true, () => false)) return null;
      return found;
    }
    const up = path.dirname(at);
    if (up === at) return null;
    at = up;
  }
}

/** The stamp of these files as they are now: each one's inode, mtime and size, `-` for one that isn't there. */
export async function fileStamps(files: readonly string[]): Promise<string> {
  const each = await Promise.all(files.map((file) => stat(file).then((st) => `${st.ino}:${st.mtimeMs}:${st.size}`, () => '-')));
  return each.join('|');
}

/** The user's own git config files: `init.defaultBranch` is usually set there. */
export function globalConfigFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME || os.homedir();
  return [path.join(home, '.gitconfig'), path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'git', 'config')];
}

/** The branch a HEAD file has out (`refs/heads/…`); null when detached, or it can't be read. */
export async function branchOfHead(headFile: string): Promise<string | null> {
  return /^ref: (refs\/heads\/[A-Za-z0-9._/-]+)\s*$/.exec(await readFile(headFile, 'utf8').catch(() => ''))?.[1] ?? null;
}

/** A ref's own files: its loose file and packed-refs, where git looks for it. */
export function refFiles(dirs: GitDirs, ref: string): string[] {
  return [path.join(dirs.commonDir, ref), path.join(dirs.commonDir, 'packed-refs')];
}

// A branch's own ref: one loose file or a line of packed-refs.
export const BRANCH_REF = /^refs\/(heads|remotes)\/[A-Za-z0-9._/-]+$/;

/** The config files git reads for a repo: its own, the worktree's, the user's. */
export function configFiles(dirs: GitDirs, env: NodeJS.ProcessEnv = process.env): string[] {
  return [path.join(dirs.commonDir, 'config'), path.join(dirs.gitDir, 'config.worktree'), ...globalConfigFiles(env)];
}

/**
 * The stamp of where `dir` sits in its repo: the folder itself and the
 * `.git` it is found from (what `rev-parse --show-toplevel/--show-prefix`
 * and `--git-path` answer from); null when it is in none, or is gone.
 */
export async function placeStamp(dir: string): Promise<string | null> {
  // The folder by its inode alone: a file made in it moves its mtime, not its place.
  const [dirs, own] = await Promise.all([gitDirsOf(dir), stat(dir).then((st) => st.ino, () => null)]);
  return dirs && own !== null ? `${dirs.dotGit}:${dirs.dotGitIno}|${own}` : null;
}

/**
 * The stamp of a repo's worktree list (`git worktree list`): its worktrees
 * folder and each one's own folder in it (a `locked` file comes and
 * goes there), each worktree's HEAD and the branch it has out (its commit
 * is listed too), and the `.git` each names (gone: prunable).
 */
export async function worktreesStamp(dirs: GitDirs): Promise<string> {
  const folder = path.join(dirs.commonDir, 'worktrees');
  const names = (await readdir(folder).catch(() => [] as string[])).sort();
  const heads = [path.join(dirs.commonDir, 'HEAD'), ...names.map((name) => path.join(folder, name, 'HEAD'))];
  const [branches, pointed] = await Promise.all([
    Promise.all(heads.map(branchOfHead)),
    Promise.all(names.map(async (name) => (await readFile(path.join(folder, name, 'gitdir'), 'utf8').catch(() => '')).trim())),
  ]);
  return fileStamps([
    folder, ...names.map((name) => path.join(folder, name)), ...heads, ...names.map((name) => path.join(folder, name, 'gitdir')),
    ...pointed.filter(Boolean),
    ...branches.flatMap((ref) => (ref ? refFiles(dirs, ref) : [])),
  ]);
}

/**
 * The stamp of every ref a repo has and where HEAD points: its HEAD, the
 * refs folder and each folder under it (git puts a ref there through a
 * lock file and a rename, which moves its folder's mtime), packed-refs,
 * and the config files (upstreams and remotes). What `for-each-ref` and a
 * `log` between refs answer from (Q-T1268); any ref moving changes it.
 */
export async function refsStamp(dirs: GitDirs): Promise<string> {
  const folders: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    folders.push(folder);
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => walk(path.join(folder, entry.name))));
  };
  await walk(path.join(dirs.commonDir, 'refs'));
  folders.sort();
  return fileStamps([path.join(dirs.gitDir, 'HEAD'), path.join(dirs.commonDir, 'packed-refs'), ...configFiles(dirs), ...folders]);
}
