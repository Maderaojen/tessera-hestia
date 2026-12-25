import path from 'node:path';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import type { ProjectLink } from '../../contract/projectLinks.js';

// The projects' links, in a file of their own (project-links.json under the
// state folder): taking the module out leaves nothing of it in the
// projects' records. `version` is the file's format; a project's list is
// kept in the order the person put it, and the suggestions they dismissed.
// A link the file can't read (a field missing or of the wrong kind) is
// dropped, the rest kept.

export type ProjectLinksEntry = { links: ProjectLink[]; dismissed: string[] };
export type ProjectLinksFile = { version: 1; projects: Record<string, ProjectLinksEntry> };

/** Where the file is, in the state folder the host gives. */
export const projectLinksPath = (stateDir: string): string => path.join(stateDir, 'project-links.json');

const isString = (value: unknown): value is string => typeof value === 'string';

function decodeLink(value: unknown): ProjectLink | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (!isString(raw.id) || !isString(raw.title) || !isString(raw.url) || !isString(raw.createdAt) || !isString(raw.updatedAt)) return null;
  return {
    id: raw.id,
    title: raw.title,
    url: raw.url,
    note: isString(raw.note) && raw.note ? raw.note : null,
    pinned: raw.pinned === true,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

function decode(value: unknown): ProjectLinksFile {
  const raw = typeof value === 'object' && value !== null ? (value as { projects?: unknown }).projects : undefined;
  const projects: Record<string, ProjectLinksEntry> = {};
  if (typeof raw === 'object' && raw !== null) {
    for (const [id, entry] of Object.entries(raw)) {
      if (typeof entry !== 'object' || entry === null) continue;
      const { links, dismissed } = entry as { links?: unknown; dismissed?: unknown };
      projects[id] = {
        links: Array.isArray(links) ? links.map(decodeLink).filter((link): link is ProjectLink => link !== null) : [],
        dismissed: Array.isArray(dismissed) ? dismissed.filter(isString) : [],
      };
    }
  }
  return { version: 1, projects };
}

export function projectLinksStore(file: string): JsonFileStore<ProjectLinksFile> {
  return jsonFileStore({ path: file, empty: () => ({ version: 1, projects: {} }), decode });
}

/** The pinned links first, each group in its kept order: the list as shown. */
export function shownOrder(links: readonly ProjectLink[]): ProjectLink[] {
  return [...links.filter((link) => link.pinned), ...links.filter((link) => !link.pinned)];
}
