import { checkFolder, type FolderFacts } from '../contract/folderCheck.js';
import type { ProjectDto, ProjectRootCheck } from '../contract/projects.js';
import type { Project } from '../project-store/index.js';
import { rootFacts } from './folderFacts.js';
import { legacyPaths } from '../project-store/migration.js';

/** Past this, a project list goes out without the rootChecks not worked out yet (none shown rather than a late list). */
export const ROOT_CHECK_BUDGET_MS = 1500;

/**
 * Why `project`'s root asks to be confirmed, if it does
 * (docs/plans/project-roots.md B3「根目錄需要確認」): it has none; a project
 * made before it has the same root (two projects migrated onto one
 * folder: the later one asks); or, by contract/folderCheck.ts, the root
 * holds several git repos, unless the user kept this root
 * (「維持目前的根目錄」). Inside a repo isn't asked about (the system
 * doesn't guess). `all` is every live project; `facts` the root's, null
 * when not known (nothing said of its repos then).
 */
export function rootCheckOf(project: Project, all: readonly Project[], facts: FolderFacts | null): ProjectRootCheck | undefined {
  if (project.root === null) return { code: 'root_missing' };
  const earlier = all.find((other) => other.id !== project.id && other.root === project.root
    && (other.createdAt < project.createdAt || (other.createdAt === project.createdAt && all.indexOf(other) < all.indexOf(project))));
  if (earlier) return { code: 'root_shared', params: { projectId: earlier.id, name: earlier.name } };
  if (!facts || project.rootKept?.path === project.root) return undefined;
  const repos = checkFolder('root', { ...facts, rootOwner: null }).notes.find((note) => note.code === 'contains_repos');
  return repos ? { code: 'contains_repos', params: repos.params } : undefined;
}

/** A project as the API sends it: `paths` still worked out for apps before roots. */
export function toProjectDto(project: Project, all: readonly Project[], facts: FolderFacts | null = null): ProjectDto {
  const rootCheck = rootCheckOf(project, all, facts);
  return {
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    deletedAt: project.deletedAt,
    root: project.root,
    links: project.links,
    ...(rootCheck ? { rootCheck } : {}),
    paths: legacyPaths(project),
  };
}

/**
 * `projects` as sent, each judged against `all` and its root's facts
 * (projects/folderFacts.ts rootFacts, kept a while). Roots whose facts
 * aren't read within ROOT_CHECK_BUDGET_MS go without them this time, and
 * the log says project_root_check_slow.
 */
export async function projectDtos(projects: readonly Project[], all: readonly Project[] = projects, readFacts: (root: string) => Promise<FolderFacts> = rootFacts): Promise<ProjectDto[]> {
  const facts = new Map<string, FolderFacts>();
  const roots = [...new Set(projects.flatMap((project) => (project.root !== null ? [project.root] : [])))];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), ROOT_CHECK_BUDGET_MS); });
  const read = Promise.all(roots.map(async (root) => {
    const found = await readFacts(root).catch(() => null);
    if (found) facts.set(root, found);
  }));
  try {
    if ((await Promise.race([read, budget])) === 'late') console.warn(`[projects] project_root_check_slow: ${roots.length - facts.size} root(s) not checked in ${ROOT_CHECK_BUDGET_MS} ms`);
  } finally {
    clearTimeout(timer);
  }
  const known = new Map(facts);
  return projects.map((project) => toProjectDto(project, all, project.root !== null ? known.get(project.root) ?? null : null));
}
