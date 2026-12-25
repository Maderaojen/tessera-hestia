import { appPreviewAddress, freshBuilds, previewBuildKey, type PreviewRecord } from '../../contract/appPreviews.js';
import { t } from '../../i18n/index.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { PreviewStore } from './store.js';

// 「〈工單〉可以預覽了」 as a push the moment `npm run preview:app` puts a new
// preview here (docs/specs/app-previews.md §3「做好就說」; the user's 「每次pr後
// 測試部署久到讓我都忘記每一輪改了什麼」): the previews dir is read every
// READY_POLL_MS (on the host's schedule, index.ts); a preview not there at the last read (a new build:
// contract's previewBuildKey, the app's notice's rule too) is pushed, its
// tap opening the app's 預覽版本 at it (appPreviewAddress). What is there
// when the backend starts is only remembered, so a restart pushes nothing
// old. A read that fails is tried again at the next one.
//
// Only as its conversation's (the owner's decision, 2026-11-20: 「preview
// ready」 push only to the owning conversation, as the app's notice is only
// told in it): the push is about the session its ticket belongs to now
// (`ticketSession`, ModuleHost.tickets.session), so a device showing that
// conversation gets the app's notice instead. A preview with no ticket, one
// whose conversation isn't known, or a host without the ledger (no
// ticketSession: app-previews never needs the ledger to work) is pushed as
// before, to every device.

export const READY_POLL_MS = 15_000;

export type ReadyWatch = { check(): Promise<PreviewRecord[]> };

/** The conversation a ticket belongs to now; null: none known. */
export type TicketSession = (ticketId: string) => Promise<string | null>;

export function watchReadyPreviews(store: PreviewStore, push: ModuleHost['push'], ticketSession: TicketSession | undefined): ReadyWatch {
  let known: Set<string> | null = null;
  let checking: Promise<PreviewRecord[]> | null = null;

  async function read(): Promise<PreviewRecord[]> {
    const records = await store.list().catch(() => null);
    if (!records) return [];
    const fresh = freshBuilds(known, records, previewBuildKey);
    known = new Set(records.map(previewBuildKey));
    for (const record of fresh) {
      const sessionId = record.ticket && ticketSession ? await ticketSession(record.ticket).catch(() => null) : null;
      await push.send(
        { title: t('appPreviews.push.title'), body: t('appPreviews.push.body', { title: record.label }), url: appPreviewAddress(record.id), tag: `app-preview:${record.id}` },
        sessionId ? { event: 'app_preview.ready', sessionId } : { event: 'app_preview.ready' },
      ).catch((error) => console.error('[app-previews] push failed', error));
    }
    return fresh;
  }

  function check(): Promise<PreviewRecord[]> {
    checking ??= read().finally(() => { checking = null; });
    return checking;
  }

  return { check };
}
