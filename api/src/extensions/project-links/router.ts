import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { JsonFileStore } from '@maderaojen/json-file-store';
import {
  PROJECT_LINK_NOTE_MAX, PROJECT_LINK_TITLE_MAX, PROJECT_LINK_URL_MAX, PROJECT_LINKS_MAX, PROJECT_LINKS_VERSION,
  parseLinkUrl, sameLinkKey,
  type ProjectLink, type ProjectLinkRemoved, type ProjectLinkSaved, type ProjectLinkSuggestion, type ProjectLinkSuggestions,
  type ProjectLinkSuggestionsDismissed, type ProjectLinksList,
} from '../../contract/projectLinks.js';
import type { ModuleHost } from '../../module-host/types.js';
import { oneAtATime } from '../../contract/oneAtATime.js';
import { shownOrder, type ProjectLinksEntry, type ProjectLinksFile } from './store.js';

// /api/project-links (docs/specs/project-links.md 「主機端」). Behind the
// API's own authentication, as notes are: any login or the local tool
// (an agent may add the address it just deployed to).
export type ProjectLinksDeps = {
  store: JsonFileStore<ProjectLinksFile>;
  /** Whether the project exists (the inbox counts) and isn't deleted. */
  projectExists(id: string): Promise<boolean>;
  /** What the host finds for the project by itself (suggest.ts). */
  suggestions(projectId: string): Promise<ProjectLinkSuggestion[]>;
  http: ModuleHost['http'];
  now?: () => Date;
  newId?: () => string;
};

/** How many dismissed suggestions a project remembers (the oldest go first). */
const MAX_DISMISSED = 200;

const title = z.string().trim().min(1).max(PROJECT_LINK_TITLE_MAX);
const note = z.string().trim().max(PROJECT_LINK_NOTE_MAX).nullable();
const url = z.string().max(PROJECT_LINK_URL_MAX);
const newSchema = z.object({
  title,
  url,
  note: note.optional(),
  pinned: z.boolean().optional(),
  position: z.number().int().min(0).optional(),
  suggestion: z.string().min(1).max(500).optional(),
});
const updateSchema = z.object({ title: title.optional(), url: url.optional(), note: note.optional(), pinned: z.boolean().optional() });
const orderSchema = z.object({ ids: z.array(z.string()).max(PROJECT_LINKS_MAX * 2) });
const dismissSchema = z.object({ key: z.string().min(1).max(500) });

const EMPTY: ProjectLinksEntry = { links: [], dismissed: [] };

export function createProjectLinksRouter(deps: ProjectLinksDeps): Router {
  const router = Router();
  const { sendError } = deps.http;
  const now = () => (deps.now?.() ?? new Date()).toISOString();
  const newId = deps.newId ?? randomUUID;
  // One write at a time: each reads the file the last one left.
  const serially = oneAtATime();

  async function entryOf(projectId: string): Promise<ProjectLinksEntry> {
    return (await deps.store.load()).projects[projectId] ?? EMPTY;
  }

  /** Changes one project's entry and writes it; `change` may throw a Refusal. */
  function update<T>(projectId: string, change: (entry: ProjectLinksEntry) => { entry: ProjectLinksEntry; answer: T }): Promise<T> {
    return serially(async () => {
      const file = await deps.store.load();
      const { entry, answer } = change(file.projects[projectId] ?? EMPTY);
      await deps.store.save({ version: 1, projects: { ...file.projects, [projectId]: entry } });
      return answer;
    });
  }

  const list = (projectId: string, entry: ProjectLinksEntry): ProjectLinksList => ({ version: PROJECT_LINKS_VERSION, projectId, links: shownOrder(entry.links) });

  class Refusal extends Error {
    constructor(readonly status: number, readonly code: string) { super(code); }
  }
  function refuse(res: Response, error: unknown): void {
    if (error instanceof Refusal) sendError(res, error.status, error.code, error.code);
    else throw error;
  }

  /** The project named in the path, or null once answered 404. */
  async function project(projectId: string, res: Response): Promise<string | null> {
    if (await deps.projectExists(projectId)) return projectId;
    sendError(res, 404, 'not_found', 'project not found');
    return null;
  }

  function checkedUrl(value: string): string {
    const parsed = parseLinkUrl(value);
    if (!parsed) throw new Refusal(400, 'project_link_invalid_url');
    return value.trim();
  }

  router.get('/:projectId', async (req, res) => {
    const projectId = await project(String(req.params.projectId), res);
    if (!projectId) return;
    res.json(list(projectId, await entryOf(projectId)));
  });

  router.post('/:projectId/links', async (req, res) => {
    const parsed = newSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'invalid_request', parsed.error.message);
    const projectId = await project(String(req.params.projectId), res);
    if (!projectId) return;
    const body = parsed.data;
    try {
      const at = now();
      const link: ProjectLink = { id: newId(), title: body.title, url: checkedUrl(body.url), note: body.note || null, pinned: body.pinned ?? false, createdAt: at, updatedAt: at };
      const saved = await update(projectId, (entry) => {
        if (entry.links.length >= PROJECT_LINKS_MAX) throw new Refusal(409, 'project_links_full');
        const links = [...entry.links];
        links.splice(Math.min(body.position ?? links.length, links.length), 0, link);
        const dismissed = body.suggestion && !entry.dismissed.includes(body.suggestion) ? [...entry.dismissed, body.suggestion].slice(-MAX_DISMISSED) : entry.dismissed;
        return { entry: { links, dismissed }, answer: link };
      });
      res.status(201).json({ link: saved } satisfies ProjectLinkSaved);
    } catch (error) {
      refuse(res, error);
    }
  });

  router.patch('/:projectId/links/:linkId', async (req, res) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'invalid_request', parsed.error.message);
    const projectId = await project(String(req.params.projectId), res);
    if (!projectId) return;
    const linkId = String(req.params.linkId);
    const body = parsed.data;
    try {
      const nextUrl = body.url === undefined ? undefined : checkedUrl(body.url);
      const saved = await update(projectId, (entry) => {
        const index = entry.links.findIndex((link) => link.id === linkId);
        if (index < 0) throw new Refusal(404, 'project_link_not_found');
        const before = entry.links[index]!;
        const link: ProjectLink = {
          ...before,
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(nextUrl !== undefined ? { url: nextUrl } : {}),
          ...(body.note !== undefined ? { note: body.note || null } : {}),
          ...(body.pinned !== undefined ? { pinned: body.pinned } : {}),
          updatedAt: now(),
        };
        const links = [...entry.links];
        // Pinned now: to the top of the pinned ones, where the person looks for it.
        if (body.pinned === true && !before.pinned) {
          links.splice(index, 1);
          links.unshift(link);
        } else {
          links[index] = link;
        }
        return { entry: { ...entry, links }, answer: link };
      });
      res.json({ link: saved } satisfies ProjectLinkSaved);
    } catch (error) {
      refuse(res, error);
    }
  });

  router.delete('/:projectId/links/:linkId', async (req, res) => {
    const projectId = await project(String(req.params.projectId), res);
    if (!projectId) return;
    const linkId = String(req.params.linkId);
    try {
      const removed = await update(projectId, (entry) => {
        const index = entry.links.findIndex((link) => link.id === linkId);
        if (index < 0) throw new Refusal(404, 'project_link_not_found');
        return { entry: { ...entry, links: entry.links.filter((link) => link.id !== linkId) }, answer: { link: entry.links[index]!, position: index } };
      });
      res.json(removed satisfies ProjectLinkRemoved);
    } catch (error) {
      refuse(res, error);
    }
  });

  // The order wanted; an id it doesn't know is skipped, a link it leaves out keeps its place after them.
  router.put('/:projectId/order', async (req, res) => {
    const parsed = orderSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'invalid_request', parsed.error.message);
    const projectId = await project(String(req.params.projectId), res);
    if (!projectId) return;
    const entry = await update(projectId, (current) => {
      const byId = new Map(current.links.map((link) => [link.id, link]));
      const ordered = [...new Set(parsed.data.ids)].map((id) => byId.get(id)).filter((link): link is ProjectLink => !!link);
      const rest = current.links.filter((link) => !parsed.data.ids.includes(link.id));
      const next = { ...current, links: [...ordered, ...rest] };
      return { entry: next, answer: next };
    });
    res.json(list(projectId, entry));
  });

  router.get('/:projectId/suggestions', async (req, res) => {
    const projectId = await project(String(req.params.projectId), res);
    if (!projectId) return;
    const [entry, found] = await Promise.all([entryOf(projectId), deps.suggestions(projectId).catch(() => [] as ProjectLinkSuggestion[])]);
    const saved = new Set(entry.links.map((link) => sameLinkKey(link.url)));
    const suggestions = found.filter((suggestion) => !entry.dismissed.includes(suggestion.key) && !saved.has(sameLinkKey(suggestion.url)));
    res.json({ version: PROJECT_LINKS_VERSION, suggestions, dismissed: entry.dismissed } satisfies ProjectLinkSuggestions);
  });

  router.post('/:projectId/suggestions/dismissed', async (req, res) => {
    const parsed = dismissSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'invalid_request', parsed.error.message);
    const projectId = await project(String(req.params.projectId), res);
    if (!projectId) return;
    const { key } = parsed.data;
    const dismissed = await update(projectId, (entry) => {
      const next = entry.dismissed.includes(key) ? entry.dismissed : [...entry.dismissed, key].slice(-MAX_DISMISSED);
      return { entry: { ...entry, dismissed: next }, answer: next };
    });
    res.json({ dismissed } satisfies ProjectLinkSuggestionsDismissed);
  });

  return router;
}
