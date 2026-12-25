import path from 'node:path';
import { APP_PREVIEWS_CAPABILITY, APP_PREVIEWS_MODULE_ID, previewTicketIds, previewTicketLooks, type PreviewRecord } from '../../contract/appPreviews.js';
import type { ModuleSeenChange } from '../../module-host/types.js';
import type { HestiaModule, ModuleHost, ModuleRoute } from '../../module-host/types.js';
import { approveBuild } from './approve.js';
import { tellSeen } from './handoff.js';
import { listDecided, previewsToSend } from './passes.js';
import { previewLinks, type PreviewLinks } from './links.js';
import { createOpenRouter, createSignedInRouter, ROUTE_PATH } from './router.js';
import { READY_POLL_MS, watchReadyPreviews } from './ready.js';
import { previewStore } from './store.js';

// 預覽版本: the worktrees' app previews that
// `npm run preview:app` built on this host, listed for Hestia Dev to
// switch to without a merge or a deploy (each with its ticket's project,
// asked through the host's `tickets`, so the app groups them by project),
// and their zips handed to its
// updaters by a short-lived link; a new one is pushed as it lands (ready.ts). A built-in module (ADR 0070) on the
// module host's ports; like device-approval, main.ts adds it to the
// modules for its signed-in route and capability, and passes its open
// route (the zips) to createApp's publicRoutes. The previews dir is
// <stateDir>/previews — the dev backend's is where preview-app.mjs writes
// by default; production's stays empty and lists nothing — or
// HESTIA_PREVIEWS_DIR (main.ts passes it).
// A folder moved or renamed in Hestia updates the previews' worktrees
// (paths.onRelocate, store.ts relocate). Taking it out is this folder,
// its test folder and its lines in main.ts; the app then shows no
// 預覽版本 (no capability), and contract/appPreviews.ts and the apps'
// pieces can follow (the spec lists every place).

// 一個通過 (ADR 0099, 2026-12-05): a preview is decided by its ticket's own
// 通過 (passes.ts), and that pass sends the work on (`ticketsPassed`, from
// the ledger through ModuleHost.tickets.passed): the conversation is told
// to land, as 沒問題 told it (handoff.ts). POST /:id/seen stays for apps
// from before. Either way the build's commit is also approved for
// tessera-fleet's 等人確認 (ModuleHost approvals, approve.ts):
// in the background, after the conversation is told; nothing the person sees.

/** The previews whose newest build was decided, each with its tickets (none: left out). */
export function seenChanges(previews: readonly { id: string; label: string; ticket?: string; tickets?: string[]; seen?: { at: string } }[]): ModuleSeenChange[] {
  return previews.flatMap((preview) => {
    const tickets = previewTicketIds(preview);
    return preview.seen && tickets.length ? [{ id: preview.id, label: preview.label, seenAt: preview.seen.at, tickets }] : [];
  });
}

export type AppPreviewsOptions = { dir?: string; now?: () => number; links?: PreviewLinks; readyPollMs?: number };

export function createAppPreviewsModule(host: ModuleHost, options: AppPreviewsOptions = {}): { module: HestiaModule; publicRoutes: ModuleRoute[] } {
  const now = options.now ?? Date.now;
  // A preview whose worktree was parked (ADR 0107) is kept, not taken for done with.
  const store = previewStore(options.dir || path.join(host.stateDir, 'previews'), now, () => host.tickets.parkedWorktrees());
  const links = options.links ?? previewLinks(now);
  const handOff = async (record: PreviewRecord) => {
    const told = await tellSeen(record, { session: host.tickets.session, send: host.sessions.send, workflow: host.workflows?.of });
    void approveBuild(record, { approve: host.approvals?.approve });
    return told;
  };
  // A folder moved or renamed: the previews' worktrees follow.
  host.paths.onRelocate?.({ id: APP_PREVIEWS_MODULE_ID, plan: (map) => store.relocate(map, false), apply: (map) => store.relocate(map, true) });
  return {
    module: {
      id: APP_PREVIEWS_MODULE_ID,
      capabilities: [APP_PREVIEWS_CAPABILITY],
      routes: [{ path: ROUTE_PATH, router: createSignedInRouter({ store, links, http: host.http, requireLogin: host.auth.requireLogin, ticketProject: host.tickets.project, ticketsAbout: host.tickets.about, tellSeen: handOff, ...(host.workflows ? { workflow: host.workflows.of } : {}) }) }],
      // The tickets whose newest build waits for the person's look, each with when it was built: the ledger counts them
      // as waiting on them while in work, and takes 通過 from work for them (ADR 0099) — not one built before the
      // ticket was last sent back (2026-12-05). Not asked of the ledger (it asks this): a
      // passed ticket isn't in work, so the ledger leaves it out itself.
      async ticketLooks() { return previewTicketLooks(await store.list()); },
      // What was decided (its ticket passed, or a build said 沒問題 the older way), for the dev deploy timeline's 「未來」.
      async ticketsSeen() { return seenChanges(await listDecided(store, host.tickets.about)); },
      // 一個通過 (ADR 0099): the tickets passed with nothing sent yet — each one's preview's conversation told to send it, as 沒問題 did (handoff.ts).
      // Answers those told (2026-12-11): a ticket with no preview, or whose conversation had nothing to be told, the ledger sends itself.
      async ticketsPassed(ids) {
        const told = new Set<string>();
        const passed = new Set(ids);
        for (const record of previewsToSend(await store.list(), ids)) {
          if (await handOff(record) === 'none') continue;
          for (const ticket of previewTicketIds(record)) if (passed.has(ticket)) told.add(ticket);
        }
        return [...told];
      },
      // A new preview pushed as it lands, to its ticket's conversation (ready.ts); the first read only remembers what is there.
      start() {
        const ready = watchReadyPreviews(store, host.push, host.tickets.session);
        void ready.check();
        host.schedule?.every({ id: 'app-previews.ready', everyMs: options.readyPollMs ?? READY_POLL_MS, run: () => ready.check() });
      },
    },
    publicRoutes: [{ path: ROUTE_PATH, router: createOpenRouter({ store, links, http: host.http }) }],
  };
}
