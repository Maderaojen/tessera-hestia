import type { NoticeCatalogEntry, NoticeEvent } from '../../contract/noticeLog.js';
import type { ModuleSignal } from '../../module-host/types.js';
import type { Journal } from './journal.js';
import { NOTICE_LOG_TUNING } from './tuning.js';

// What goes into the journal (journal.ts) from the core's signals and the
// app's notice events. A reading the core repeats every poll (the screen a
// turn waits on, a launch screen) is kept when it changes, per session and
// per where it was read; a send's stages and a transcript's states are
// changes already. A send's text is kept up to its length limit. The
// app's notice catalog is kept when it differs from the last one kept, and
// once a day (each day's journal has the catalog its events go with).

export type Recorder = {
  signal(signal: ModuleSignal): void;
  notices(events: readonly NoticeEvent[], receivedAt: string): void;
  catalog(notices: readonly NoticeCatalogEntry[], receivedAt: string): void;
};

/** A catalog as compared for being the same one: its entries, in order of id. */
const catalogKey = (notices: readonly NoticeCatalogEntry[]) => notices.map((notice) => `${notice.id}:${notice.group}`).sort().join('\n');

/** The key a repeated reading is compared by; null: always kept. */
function repeatKey(signal: ModuleSignal): { slot: string; value: string } | null {
  switch (signal.type) {
    case 'interaction':
      // The turn's state (from the core's effects) and a pane's sample are two readings.
      return { slot: `${signal.sessionId}|interaction|${signal.sample === undefined ? 'state' : 'pane'}`, value: `${signal.kind}|${signal.promptId}` };
    case 'launch_screen':
      return { slot: `${signal.sessionId}|launch|${signal.via}`, value: `${signal.kind}|${signal.screenId}` };
    default:
      return null;
  }
}

export function createRecorder(journal: Pick<Journal, 'append' | 'today'>, tuning: { textChars: number } = NOTICE_LOG_TUNING): Recorder {
  const last = new Map<string, string>();
  return {
    signal(signal) {
      const key = repeatKey(signal);
      if (key) {
        if (last.get(key.slot) === key.value) return;
        last.set(key.slot, key.value);
        // A turn that waits on nothing again: the next pane sample is new, even of the same screen.
        if (signal.type === 'interaction' && signal.kind === null) last.delete(`${signal.sessionId}|interaction|pane`);
      }
      const kept = signal.type === 'send' && signal.text.length > tuning.textChars ? { ...signal, text: signal.text.slice(0, tuning.textChars) } : signal;
      void journal.append({ kind: 'signal', signal: kept });
    },
    notices(events, receivedAt) {
      for (const event of events) void journal.append({ kind: 'notice', receivedAt, event });
    },
    catalog(notices, receivedAt) {
      const key = `${journal.today()}|${catalogKey(notices)}`;
      if (last.get('catalog') === key) return;
      last.set('catalog', key);
      void journal.append({ kind: 'catalog', receivedAt, notices: [...notices] });
    },
  };
}
