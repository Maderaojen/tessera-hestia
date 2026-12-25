// Which project a folder belongs to: the one rule (ADR 0112, Q-T1274,
// docs/plans/project-roots.md「去重複」1), for the host and the app alike.
// Pure POSIX string logic, no node:path: the web app bundles it too. Paths
// are compared as written; a caller that must follow symbolic links
// realpaths them first (the host does: files/folder-marks.ts,
// files/project-roots.ts).
//
// A project's folders are its root and its related folders (links). A
// project holds a folder when one of its folders is that folder or one
// above it. The closest such folder wins: a project rooted at /w/app beats
// one with /w. At the same folder several projects can tie; among them a
// root before a related folder, then the project whose root holds the
// folder deepest (a checkout two projects list as related goes to the one
// it sits in), then as listed. A deleted project holds nothing.

/** What the rule reads of a project: the host's records and the app's ProjectDto both fit. */
export type ProjectFoldersLike = {
  id: string;
  root: string | null;
  links: readonly { path: string }[];
  deletedAt?: string | null;
};

/** `path` written plainly: no repeated, trailing, `.` or `..` parts. An absolute path stays absolute. */
function plain(path: string): string {
  const absolute = path.startsWith('/');
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop();
      else if (!absolute) parts.push(part);
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join('/');
  return absolute ? `/${joined}` : joined;
}

/** `path` relative to `folder` ('' for the folder itself), or null when it isn't in it. */
export function relativeIn(folder: string, path: string): string | null {
  const base = plain(folder);
  const at = plain(path);
  if (at === base) return '';
  if (base === '/') return at.startsWith('/') ? at.slice(1) : null;
  return at.startsWith(`${base}/`) ? at.slice(base.length + 1) : null;
}

/** Whether `path` is `folder` or inside it. */
export function isInFolder(path: string, folder: string): boolean {
  return relativeIn(folder, path) !== null;
}

/** Of `folders`, the closest one holding `path` (the first of equals); null when none does. */
export function closestFolder(folders: readonly string[], path: string): string | null {
  let best: { folder: string; depth: number } | null = null;
  for (const folder of folders) {
    if (!isInFolder(path, folder)) continue;
    const depth = plain(folder).length;
    if (!best || depth > best.depth) best = { folder, depth };
  }
  return best?.folder ?? null;
}

/** A project's folders: its root first, then its related folders as added. */
export function projectFolders(project: Pick<ProjectFoldersLike, 'root' | 'links'>): { path: string; root: boolean }[] {
  return [...(project.root !== null ? [{ path: project.root, root: true }] : []), ...project.links.map((link) => ({ path: link.path, root: false }))];
}

/** The project's folder holding `path`, the closest of them; null when none does. */
export function projectFolderOf(project: Pick<ProjectFoldersLike, 'root' | 'links'>, path: string): string | null {
  return closestFolder(projectFolders(project).map((folder) => folder.path), path);
}

/** Every project holding `folder` at the closest folder, the likeliest first (the rule above); none when no project holds it. */
export function projectsOfFolder<P extends ProjectFoldersLike>(projects: readonly P[], folder: string): P[] {
  const found: { project: P; root: boolean; home: number; order: number }[] = [];
  let bestDepth = -1;
  projects.forEach((project, order) => {
    if (project.deletedAt) return;
    const home = project.root !== null && isInFolder(folder, project.root) ? plain(project.root).length : -1;
    for (const entry of projectFolders(project)) {
      if (!isInFolder(folder, entry.path)) continue;
      const depth = plain(entry.path).length;
      if (depth < bestDepth) continue;
      if (depth > bestDepth) {
        found.length = 0;
        bestDepth = depth;
      }
      const already = found.find((one) => one.project === project);
      if (already) already.root ||= entry.root;
      else found.push({ project, root: entry.root, home, order });
    }
  });
  return found
    .sort((a, b) => Number(b.root) - Number(a.root) || b.home - a.home || a.order - b.order)
    .map((one) => one.project);
}

/** The project `folder` belongs to (projectsOfFolder's likeliest); null when none holds it. */
export function projectOfFolder<P extends ProjectFoldersLike>(projects: readonly P[], folder: string): P | null {
  return projectsOfFolder(projects, folder)[0] ?? null;
}
