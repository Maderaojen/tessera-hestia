import { PROJECT_LINKS_CAPABILITY, PROJECT_LINKS_MODULE_ID } from '../../contract/projectLinks.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createProjectLinksRouter, type ProjectLinksDeps } from './router.js';
import { projectLinksPath, projectLinksStore } from './store.js';
import { findSuggestions, readSmallText } from './suggest.js';

// 重要連結 (「移除方式」 there): each project's
// important links, kept per host in their own file (project-links.json),
// and the ones the host finds for it by itself (suggest.ts: its
// repository's web page, its install pages, its homepage and sites),
// offered, never saved until added. A built-in module (ADR 0070): of the
// core only the module host — the projects and their folders, git's
// remotes, the reading list a file is checked against. Taking it out (this
// folder, its line in main.ts) leaves the projects as they are; the app
// then offers no links.

export type ProjectLinksOptions = {
  /** The install site's address (HESTIA_SIDELOAD_SITE), for sideload.json's install pages; none: not suggested. */
  sideloadSite?: string | null;
} & Partial<Pick<ProjectLinksDeps, 'store' | 'now' | 'newId'>>;

export function createProjectLinksModule(host: ModuleHost, options: ProjectLinksOptions = {}): HestiaModule {
  // A file on the reading list (denied-paths/index.ts) is never read for a suggestion.
  async function readText(file: string): Promise<string | null> {
    if (await host.files.deniedTier(file).catch(() => 'always' as const)) return null;
    return readSmallText(file);
  }
  const router = createProjectLinksRouter({
    store: options.store ?? projectLinksStore(projectLinksPath(host.stateDir)),
    projectExists: (id) => host.projects.exists(id),
    async suggestions(projectId) {
      const folders = (await host.projects.folders?.(projectId)) ?? [];
      return findSuggestions({ folders, remotes: async (folder) => (await host.git.remotes?.(folder)) ?? null, readText, sideloadSite: options.sideloadSite?.trim() || null });
    },
    http: host.http,
    now: options.now,
    newId: options.newId,
  });
  return { id: PROJECT_LINKS_MODULE_ID, capabilities: [PROJECT_LINKS_CAPABILITY], routes: [{ path: '/project-links', router }] };
}
