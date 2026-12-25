import { isInFolder, projectFolderOf } from './projectFolders.js';

// Whether a folder fits what it is picked for (docs/plans/project-roots.md
// B3): the one rule, for the host and the app alike. The app calls it on
// the facts a listing's marks already carry, so the picker's warning shows
// with the selection and nothing is asked; the host calls it again on the
// facts it gathers itself (projects/folderFacts.ts) before every write, and
// for a project's rootCheck: the host's answer is the one that counts.
// Pure: no file system, no node:path (the web app bundles it too).
//
// The prototype's check() (docs/plans/project-roots/flow.html), one to one:
// at most one note, the first that holds, in the order below.

/** What a folder is picked for: a new project's root, the right root of one, where a new folder is made, a related folder, where a session starts. */
export type FolderCheckPurpose = 'root' | 'fixroot' | 'parent' | 'link' | 'session';

/** The tunable numbers of the rule: only here. */
export const FOLDER_CHECK_TUNING = {
  /** A folder directly holding this many git repos or more is likely not one project's root. */
  containsReposAt: 2,
} as const;

/**
 * What is known of the folder. `repoTop`: the top of the git work tree it
 * is in (itself when it is one), null when it is in none or that isn't
 * known; `childRepos`: how many of its direct subfolders are git work
 * trees, null when not known (then nothing is said about it);
 * `rootOwner`: the project whose root it is.
 */
export type FolderFacts = {
  path: string;
  repoTop: string | null;
  childRepos: number | null;
  rootOwner: { id: string; name: string } | null;
};

/** The project it is picked for, when there is one (fixroot, link, session). */
export type FolderCheckContext = {
  projectId?: string;
  name?: string;
  root?: string | null;
  links?: readonly { path: string }[];
};

export type FolderCheckNote =
  | { code: 'root_is_current' }
  | { code: 'root_taken'; params: { projectId: string; name: string } }
  | { code: 'inside_repo'; params: { top: string } }
  | { code: 'contains_repos'; params: { count: number } }
  | { code: 'parent_inside_repo'; params: { top: string } }
  | { code: 'link_is_root' }
  | { code: 'link_exists' }
  | { code: 'link_shared'; params: { projectId: string; name: string } }
  | { code: 'session_outside'; params: { name: string } };

export type FolderCheckCode = FolderCheckNote['code'];

/** Another way out a note offers: open the project the folder is the root of, or pick another folder. */
export type FolderCheckAlternative = { kind: 'open-project'; projectId: string } | { kind: 'select'; path: string };

/** `ok` false: the folder can't be used for this (the confirm button is off, the host refuses it). */
export type FolderCheck = { ok: boolean; notes: FolderCheckNote[]; alternative?: FolderCheckAlternative };

const fine: FolderCheck = { ok: true, notes: [] };
const blocked = (note: FolderCheckNote, alternative?: FolderCheckAlternative): FolderCheck => ({ ok: false, notes: [note], ...(alternative ? { alternative } : {}) });
const warned = (note: FolderCheckNote, alternative?: FolderCheckAlternative): FolderCheck => ({ ok: true, notes: [note], ...(alternative ? { alternative } : {}) });

export function checkFolder(purpose: FolderCheckPurpose, facts: FolderFacts, context: FolderCheckContext = {}): FolderCheck {
  const { path, repoTop, childRepos, rootOwner } = facts;
  const links = context.links ?? [];
  const isRoot = context.root != null && context.root === path;
  switch (purpose) {
    case 'root':
    case 'fixroot': {
      if (purpose === 'fixroot' && isRoot) return blocked({ code: 'root_is_current' });
      if (rootOwner && !(purpose === 'fixroot' && rootOwner.id === context.projectId)) {
        const note: FolderCheckNote = { code: 'root_taken', params: { projectId: rootOwner.id, name: rootOwner.name } };
        return blocked(note, purpose === 'root' ? { kind: 'open-project', projectId: rootOwner.id } : undefined);
      }
      if (repoTop !== null && repoTop !== path && isInFolder(path, repoTop)) return warned({ code: 'inside_repo', params: { top: repoTop } }, { kind: 'select', path: repoTop });
      if (childRepos !== null && childRepos >= FOLDER_CHECK_TUNING.containsReposAt) return warned({ code: 'contains_repos', params: { count: childRepos } });
      return fine;
    }
    case 'parent':
      return repoTop !== null ? warned({ code: 'parent_inside_repo', params: { top: repoTop } }) : fine;
    case 'link':
      if (isRoot) return blocked({ code: 'link_is_root' });
      if (links.some((link) => link.path === path)) return blocked({ code: 'link_exists' });
      if (rootOwner && rootOwner.id !== context.projectId) return warned({ code: 'link_shared', params: { projectId: rootOwner.id, name: rootOwner.name } });
      return fine;
    case 'session':
      // In the project: its root, a related folder, or a folder inside one (contract/projectFolders.ts).
      if (projectFolderOf({ root: context.root ?? null, links }, path) !== null) return fine;
      return warned({ code: 'session_outside', params: { name: context.name ?? '' } });
  }
}
