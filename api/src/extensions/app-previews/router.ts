import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { z } from 'zod';
import { afterSeenOf, APP_PREVIEWS_VERSION, type AppPreview, type AppPreviewsReport, type PreviewAfterSeen, type PreviewRecord, type PreviewSeenResponse } from '../../contract/appPreviews.js';
import type { ResolvedWorkflow } from '../../contract/workflow.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { PreviewLinks } from './links.js';
import { listDecided } from './passes.js';
import { PREVIEW_FILES, PREVIEW_ID, type ListedRecord, type PreviewFile, type PreviewStore } from './store.js';

// /api/app-previews.
//
//   GET /                behind the login, and only the user's own (not an
//                        agent's local tool token): the list, each part
//                        with a download link, each ticket's preview with
//                        its ticket's project (ModuleHost.tickets).
//                        Each one decided (`seen`) when one of its
//                        tickets is passed (ADR 0099, passes.ts) or its
//                        seen.json names this build.
//   POST /:id/seen       behind the login, the user's own only: the person
//                        looked at this build ({ builtAt }) — the ticket's
//                        「沒問題，開始測試」 of an app from before ADR 0099
//                        (2026-12-05; an app since passes the ticket, the
//                        ledger's accepted, which sends it): seen.json, and
//                        its conversation told to send it.
//   GET /:id/:file       in front of the login (main.ts publicRoutes): a
//                        zip, for the updater that downloads it natively;
//                        only with a link the list gave out, still valid.
//
// Codes: app_previews_unreadable (500, the folder couldn't be read),
// preview_replaced (409, a newer build is there: seen is for one build),
// preview_link_invalid (403, no link, or one not made here or past its
// time), not_found (404, no such preview or part, or past its time).

export const ROUTE_PATH = '/app-previews';

export type AppPreviewsRouterDeps = {
  store: PreviewStore;
  links: PreviewLinks;
  http: ModuleHost['http'];
  requireLogin: ModuleHost['auth']['requireLogin'];
  /** The project a ticket is in (ModuleHost.tickets); absent or null: the preview goes without one. */
  ticketProject?: (ticketId: string) => Promise<string | null>;
  /** These tickets as the ledger knows them (ModuleHost.tickets.about), for when each was passed; absent: only seen.json decides. */
  ticketsAbout?: NonNullable<ModuleHost['tickets']>['about'];
  /** Tells the ticket's conversation a build was said 沒問題 (handoff.ts); absent: only seen.json. */
  tellSeen?: (record: PreviewRecord) => Promise<unknown>;
  /** The workflow of a worktree's repo (ModuleHost.workflows.of), for what a look leads to; absent: not said (the app takes `tests`). */
  workflow?: (folder: string) => Promise<ResolvedWorkflow>;
};

function listed(record: ListedRecord, links: PreviewLinks, project: string | null, afterSeen: PreviewAfterSeen | null): AppPreview {
  const link = (file: PreviewFile) => `/api${ROUTE_PATH}/${record.id}/${file}?link=${links.make(record.id, file)}`;
  return {
    id: record.id,
    label: record.label,
    branch: record.branch,
    commit: record.commit,
    dirty: record.dirty,
    version: record.version,
    builtAt: record.builtAt,
    expiresAt: record.expiresAt,
    ...(record.ticket ? { ticket: record.ticket } : {}),
    ...(record.tickets?.length ? { tickets: [...record.tickets] } : {}),
    ...(project ? { project } : {}),
    ...(record.changes ? { changes: record.changes } : {}),
    ...(record.changedAt ? { changedAt: record.changedAt } : {}),
    ...(record.refs?.length ? { refs: [...record.refs] } : {}),
    ...(record.build ? { build: record.build } : {}),
    ...(record.mobile ? { mobile: { ...record.mobile, path: link('mobile.zip') } } : {}),
    ...(record.macos ? { macos: { ...record.macos, path: link('macos.zip') } } : {}),
    ...(record.seen ? { seen: { ...record.seen } } : {}),
    ...(afterSeen ? { afterSeen } : {}),
  };
}

/** What a look leads to for each worktree's previews, asked once per worktree; one that can't be read: not said. */
async function afterSeenOfWorktrees(records: readonly ListedRecord[], workflow: AppPreviewsRouterDeps['workflow']): Promise<Map<string, PreviewAfterSeen>> {
  const found = new Map<string, PreviewAfterSeen>();
  if (!workflow) return found;
  await Promise.all([...new Set(records.map((record) => record.worktree))].map(async (worktree) => {
    const resolved = await workflow(worktree).catch(() => null);
    if (resolved) found.set(worktree, afterSeenOf(resolved.workflow));
  }));
  return found;
}

/** The list, behind the login. */
/** Each ticket's project, asked once per list; a lookup that fails is no project (the list never fails for it). */
async function projectsOf(records: readonly ListedRecord[], ticketProject: AppPreviewsRouterDeps['ticketProject']): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!ticketProject) return found;
  const tickets = [...new Set(records.flatMap((record) => (record.ticket ? [record.ticket] : [])))];
  await Promise.all(tickets.map(async (ticket) => {
    const project = await ticketProject(ticket).catch(() => null);
    if (project) found.set(ticket, project);
  }));
  return found;
}

export function createSignedInRouter({ store, links, http, requireLogin, ticketProject, ticketsAbout, tellSeen, workflow }: AppPreviewsRouterDeps): Router {
  const router = Router();
  // What came of telling each build's 沒問題 (`<id> <builtAt>`), while this host runs: a press again tells once more
  // only when the first reached no conversation. Not known (a restart since): taken as told.
  const told = new Map<string, unknown>();
  router.get('/', requireLogin, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const records = await listDecided(store, ticketsAbout);
      const [projects, afterSeen] = await Promise.all([projectsOf(records, ticketProject), afterSeenOfWorktrees(records, workflow)]);
      const report: AppPreviewsReport = {
        version: APP_PREVIEWS_VERSION,
        previews: records.map((record) => listed(record, links, (record.ticket && projects.get(record.ticket)) || null, afterSeen.get(record.worktree) ?? null)),
      };
      res.json(report);
    } catch (error) {
      console.error('[app-previews] failed', error);
      http.sendError(res, 500, 'app_previews_unreadable', 'the previews could not be read');
    }
  });
  router.post('/:id/seen', requireLogin, async (req, res) => {
    const id = String(req.params.id);
    const asked = seenBody.safeParse(req.body ?? {});
    if (!PREVIEW_ID.test(id) || !asked.success) {
      http.sendError(res, 400, 'invalid_request', 'builtAt must be the build\'s time, as listed');
      return;
    }
    try {
      const outcome = await store.markSeen(id, asked.data.builtAt);
      if (outcome.ok) {
        // 沒問題，開始測試 starts them: the ticket's conversation told, before the press answers; never failing it.
        // Seen already (ADR 0123): told once — again only when the first press reached no conversation (told, below).
        const key = `${id} ${asked.data.builtAt}`;
        if (!outcome.already || (told.has(key) && !TOLD.has(told.get(key)))) {
          for (const other of told.keys()) if (other.startsWith(`${id} `)) told.delete(other);
          told.set(key, await tellSeen?.(outcome.record).catch((error: unknown) => console.error('[app-previews] telling the conversation failed', error)));
        }
        const body: PreviewSeenResponse = { seen: outcome.seen, ...(outcome.already ? { already: true as const } : {}) };
        res.json(body);
      } else if (outcome.why === 'replaced') {
        http.sendError(res, 409, 'preview_replaced', 'a newer build of this preview is there now; look at that one');
      } else {
        http.sendError(res, 404, 'not_found', 'no such preview, or past its time');
      }
    } catch (error) {
      console.error('[app-previews] seen failed', error);
      http.sendError(res, 500, 'app_previews_unreadable', 'the preview could not be marked seen');
    }
  });
  return router;
}

const seenBody = z.object({ builtAt: z.string().min(1).max(64) });
/** A conversation told (handoff.ts SeenHandoff): typed in, or held until its reply ends. */
const TOLD: ReadonlySet<unknown> = new Set(['sent', 'queued']);

/** The zips, in front of the login: a valid link is the only key. */
export function createOpenRouter({ store, links, http }: Omit<AppPreviewsRouterDeps, 'requireLogin'>): Router {
  const router = Router();
  router.get('/:id/:file', async (req, res) => {
    const { id, file } = req.params;
    if (!PREVIEW_ID.test(id) || !(PREVIEW_FILES as readonly string[]).includes(file)) {
      http.sendError(res, 404, 'not_found', 'no such preview file');
      return;
    }
    const link = typeof req.query.link === 'string' ? req.query.link : '';
    if (!links.valid(id, file as PreviewFile, link)) {
      http.sendError(res, 403, 'preview_link_invalid', 'the link is missing, not from this host, or past its time; list the previews again');
      return;
    }
    const found = await store.file(id, file as PreviewFile).catch(() => null);
    if (!found) {
      http.sendError(res, 404, 'not_found', 'no such preview, or past its time');
      return;
    }
    // Opened before answering: a preview replaced or deleted since the
    // check is a 404, not a broken download.
    const handle = await open(found.path, 'r').catch(() => null);
    if (!handle) {
      http.sendError(res, 404, 'not_found', 'no such preview');
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String((await handle.stat()).size));
    res.setHeader('Cache-Control', 'no-store');
    // A download that drops ends here; pipeline closes the file either way.
    await pipeline(handle.createReadStream(), res).catch(() => undefined);
  });
  return router;
}
