import { normalizeGitRemote } from '../contract/gitRemote.js';
import { isInFolder, type ProjectFoldersLike } from '../contract/projectFolders.js';

// The project a clone belongs to: a checkout outside every project's folders
// that is a copy of a project root's repository (the same remote, in
// contract/gitRemote.ts's one form). For reports from the host's own tools,
// which since platform 2.0 run in their own clones: fleet's schedules in
// ~/.cache/tessera-queue/schedules/<project>/<name> (tessera-fleet M5 E5),
// not in the main checkout the project knows (Q-T1555). Only when exactly one
// project's root has that remote: two projects of the same repository are
// none, rather than a guess. When no root has it, a related folder that does
// and sits in its own project's root names that project: a project whose
// root is a plain folder with the repository a level down (Zhuyin's root
// holds its McBopomofo checkout, which another project lists as related
// too; Q-T1558). Again only exactly one. Never throws.

/** `git remote get-url` of each remote of a folder, or null when it isn't a git checkout. */
export type RemotesOf = (folder: string) => Promise<{ url: string }[] | null>;

export async function projectOfClone(projects: readonly ProjectFoldersLike[], folder: string, remotesOf: RemotesOf): Promise<string | null> {
  const read = async (where: string): Promise<Set<string>> => {
    try {
      return new Set(((await remotesOf(where)) ?? []).map((remote) => normalizeGitRemote(remote.url)).filter((url): url is string => url !== null));
    } catch {
      return new Set();
    }
  };
  const mine = await read(folder);
  if (!mine.size) return null;
  const known = new Map<string, Promise<boolean>>();
  const same = (where: string): Promise<boolean> => {
    if (!known.has(where)) known.set(where, read(where).then((theirs) => [...theirs].some((url) => mine.has(url))));
    return known.get(where)!;
  };
  const live = projects.filter((project): project is typeof project & { root: string } => !project.deletedAt && project.root !== null);
  const byRoot: string[] = [];
  for (const project of live) if (await same(project.root)) byRoot.push(project.id);
  if (byRoot.length) return byRoot.length === 1 ? byRoot[0]! : null;
  const byLink: string[] = [];
  for (const project of live) {
    for (const link of project.links) {
      if (isInFolder(link.path, project.root) && (await same(link.path))) { byLink.push(project.id); break; }
    }
  }
  return byLink.length === 1 ? byLink[0]! : null;
}
