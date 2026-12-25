// One-time migration of STATE_DIR/projects.json to version 2
// (docs/plans/project-roots.md B1): from a bare array of projects with
// `paths` to `{ version: 2, projects }`, each with exactly one root and its
// related folders (`links`).
//
// Before rewriting, projects.json and registry.json are copied to
// STATE_DIR/backups/projects-v2-<time>/ (dialogue/archive-backup.ts); nothing
// is rewritten unless that copy is whole. Then projects.json is written
// (to a temporary file and renamed: never half a file), then the record
// STATE_DIR/projects-migration.json (version, time, backup). Whatever step
// a stop came after, the next start goes by the file itself: still an
// array, it starts over (another backup; the earlier one stays); already
// version 2, it only writes the record if missing, naming the newest
// projects-v2-* backup (null when there is none). A file of a later
// version is left alone and the store refuses to write it
// (projects_file_newer).
//
// One-way: an older backend can't read version 2; to go back, restore
// projects.json from the backup. Temporary: remove migrateProjectsFile
// once every host has run it; fromV1 and
// legacyPaths stay while project-store reads arrays and apps before roots
// read ProjectDto.paths.
import { mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import { PROJECTS_PATH, REGISTRY_PATH, STATE_DIR } from '../config.js';
import { backUpArchives, backupDir, backupsRoot } from '../dialogue/archive-backup.js';

export const PROJECTS_FILE_VERSION = 2;
const BACKUP_LABEL = `projects-v${PROJECTS_FILE_VERSION}`;

export const projectsMigrationMarker = () => path.join(STATE_DIR, 'projects-migration.json');

/** A project as version 1 stored it. */
export type ProjectV1 = {
  id: string;
  name: string;
  createdAt: string;
  deletedAt: string | null;
  paths?: { path: string; primary: boolean; addedAt: string }[];
  nextSessionNumber?: number;
};

/**
 * A project as version 2 stores it. `root` and `links` absent: its folders
 * were never known (stored before projects had paths; project-store fills
 * them from its sessions). `nextSessionNumber` absent: likewise, seeded
 * from its sessions.
 */
export type StoredProjectV2 = {
  id: string;
  name: string;
  createdAt: string;
  deletedAt: string | null;
  root?: string | null;
  links?: { path: string; addedAt: string }[];
  rootKept?: { path: string; at: string };
  nextSessionNumber?: number;
};

export type ProjectsFileV2 = { version: 2; projects: StoredProjectV2[] };

/** A version 1 project in version 2: the primary path (else the first) the root, the others related folders by when they were added; none, no root. */
export function fromV1(project: ProjectV1): StoredProjectV2 {
  const { paths, nextSessionNumber, ...rest } = project;
  const counter = nextSessionNumber === undefined ? {} : { nextSessionNumber };
  if (paths === undefined) return { ...rest, ...counter };
  const root = paths.find((entry) => entry.primary) ?? paths[0];
  const links = paths.filter((entry) => entry !== root && entry.path !== root?.path)
    .sort((a, b) => a.addedAt.localeCompare(b.addedAt))
    .map(({ path: at, addedAt }) => ({ path: at, addedAt }));
  return { ...rest, root: root?.path ?? null, links, ...counter };
}

/**
 * The folders as version 1 kept them, the root as the primary one first
 * (its addedAt the project's createdAt: version 2 keeps no date for it).
 * What project-store writes while the file is still version 1, and what
 * apps before roots read (ProjectDto.paths).
 */
export function legacyPaths(project: { root: string | null; links: readonly { path: string; addedAt: string }[]; createdAt: string }): NonNullable<ProjectV1['paths']> {
  return [
    ...(project.root !== null ? [{ path: project.root, primary: true, addedAt: project.createdAt }] : []),
    ...project.links.map((link) => ({ path: link.path, primary: false, addedAt: link.addedAt })),
  ];
}

/** What a projects.json holds: an array (version 1), version 2, or a later version. */
export function projectsFileKind(raw: unknown): 'v1' | 'v2' | 'newer' | 'unknown' {
  if (Array.isArray(raw)) return 'v1';
  const version = (raw as { version?: unknown } | null)?.version;
  if (version === PROJECTS_FILE_VERSION) return 'v2';
  if (typeof version === 'number' && version > PROJECTS_FILE_VERSION) return 'newer';
  return 'unknown';
}

async function newestBackup(): Promise<string | null> {
  const names = await readdir(backupsRoot()).catch(() => [] as string[]);
  const ours = names.filter((name) => name.startsWith(`${BACKUP_LABEL}-`)).sort();
  return ours.length > 0 ? path.join(backupsRoot(), ours[ours.length - 1]!) : null;
}

async function writeMarker(backup: string | null, now: Date): Promise<void> {
  await mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
  await writeFileAtomic(projectsMigrationMarker(), `${JSON.stringify({ version: PROJECTS_FILE_VERSION, at: now.toISOString(), backup })}\n`, { mode: 0o600 });
}

const markerExists = () => readFile(projectsMigrationMarker()).then(() => true, () => false);

/**
 * - `absent`: no projects.json yet (it is made as version 2).
 * - `migrated`: rewritten now, after the backup.
 * - `current`: already version 2 (the record written if it was missing).
 * - `legacy`: still version 1, the backup failed; tried again at the next start.
 * - `newer`: a later version, left alone.
 * - `unknown`: not a file this knows; left to the store.
 */
export type ProjectsMigration = { state: 'absent' | 'migrated' | 'current' | 'legacy' | 'newer' | 'unknown'; backup: string | null };

export async function migrateProjectsFile(now: () => Date = () => new Date()): Promise<ProjectsMigration> {
  const text = await readFile(PROJECTS_PATH, 'utf-8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (text === null) return { state: 'absent', backup: null };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { state: 'unknown', backup: null };
  }
  const kind = projectsFileKind(raw);
  if (kind === 'newer') {
    console.error(`[projects] projects_file_newer: ${PROJECTS_PATH} is version ${(raw as { version: number }).version}, newer than this backend's ${PROJECTS_FILE_VERSION}; left as is, projects can't be changed`);
    return { state: 'newer', backup: null };
  }
  if (kind === 'unknown') return { state: 'unknown', backup: null };
  if (kind === 'v2') {
    if (await markerExists()) return { state: 'current', backup: null };
    const backup = await newestBackup();
    await writeMarker(backup, now());
    return { state: 'current', backup };
  }
  const backup = backupDir(BACKUP_LABEL, now());
  try {
    await backUpArchives(backup, [], [PROJECTS_PATH, REGISTRY_PATH]);
  } catch (err) {
    console.error(`[projects] projects_migration_backup_failed: projects.json left as version 1, tried again at the next start backup=${backup}`, err);
    return { state: 'legacy', backup: null };
  }
  const file: ProjectsFileV2 = { version: PROJECTS_FILE_VERSION, projects: (raw as ProjectV1[]).map(fromV1) };
  await writeFileAtomic(PROJECTS_PATH, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  await writeMarker(backup, now());
  console.log(`[projects] projects.json moved to version ${PROJECTS_FILE_VERSION} (roots and related folders), backup in ${backup}`);
  return { state: 'migrated', backup };
}
