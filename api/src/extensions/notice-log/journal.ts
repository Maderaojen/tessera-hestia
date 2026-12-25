import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { NoticeCatalogEntry, NoticeEvent, NoticeFinding } from '../../contract/noticeLog.js';
import type { ModuleSignal } from '../../module-host/types.js';
import { NOTICE_LOG_TUNING } from './tuning.js';

// The notice log's files, under the host's
// state folder, only on this host: one ndjson a day of what happened
// (journal/<day>.ndjson: the core's signals, the app's notice events and
// its notice catalog, raw text in them, 使用者 2026-12-14) and one of what the rules found
// (findings/<day>.ndjson), and the day's analysis (reports/<day>.json,
// analyze.ts). A day is the host's local date. Each file stops
// at its day's size, with one `capped` line; days past the retention go.
// Writes are one after another, never at once.

export type JournalEntry =
  | { kind: 'signal'; signal: ModuleSignal }
  | { kind: 'notice'; receivedAt: string; event: NoticeEvent }
  /** The app's notice catalog as it sent it (rule notice.unknown-id), kept when it changes and once a day. */
  | { kind: 'catalog'; receivedAt: string; notices: NoticeCatalogEntry[] }
  | { kind: 'capped'; at: string };

/** A journal line as read back: where it is (`<day>.ndjson:<line>`) and what it says. */
export type JournalLine = { ref: string; entry: JournalEntry };

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.(?:nd)?json$/;

/** The host's local date of a time, YYYY-MM-DD. */
export function dayOf(time: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
}

/** The day `days` before `day` (local dates). */
export function dayBefore(day: string, days = 1): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return dayOf(new Date(y, m - 1, d - days));
}

export const isDay = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && dayOf(new Date(`${value}T12:00:00`)) === value;

export type JournalOptions = {
  dir: string;
  now?: () => Date;
  tuning?: { retentionDays: number; journalDayMaxBytes: number; findingsDayMaxBytes: number };
};

export type Journal = ReturnType<typeof createJournal>;

export function createJournal(options: JournalOptions) {
  const now = options.now ?? (() => new Date());
  const tuning = options.tuning ?? NOTICE_LOG_TUNING;
  const journalDir = path.join(options.dir, 'journal');
  const findingsDir = path.join(options.dir, 'findings');
  const reportsDir = path.join(options.dir, 'reports');
  // Per file: its size so far (read once), and whether its `capped` line is written.
  const sizes = new Map<string, { bytes: number; capped: boolean }>();
  let chain: Promise<void> = Promise.resolve();

  async function sizeOf(file: string): Promise<{ bytes: number; capped: boolean }> {
    let known = sizes.get(file);
    if (!known) {
      const bytes = await stat(file).then((info) => info.size, () => 0);
      known = { bytes, capped: false };
      sizes.set(file, known);
    }
    return known;
  }

  async function write(dir: string, maxBytes: number, line: object): Promise<void> {
    const at = now();
    const file = path.join(dir, `${dayOf(at)}.ndjson`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const size = await sizeOf(file);
    let text = `${JSON.stringify({ v: 1, ...line })}\n`;
    if (size.bytes + Buffer.byteLength(text) > maxBytes) {
      if (size.capped) return;
      size.capped = true;
      text = `${JSON.stringify({ v: 1, kind: 'capped', at: at.toISOString() })}\n`;
    }
    await appendFile(file, text, { mode: 0o600 });
    size.bytes += Buffer.byteLength(text);
  }

  function queue(run: () => Promise<void>): Promise<void> {
    chain = chain.then(run).catch((err: unknown) => console.error('[notice-log] notice_log_write_failed', err));
    return chain;
  }

  async function readLines(file: string, day: string): Promise<{ ref: string; value: Record<string, unknown> }[]> {
    const text = await readFile(file, 'utf8').catch(() => '');
    const lines: { ref: string; value: Record<string, unknown> }[] = [];
    text.split('\n').forEach((raw, index) => {
      if (!raw.trim()) return;
      try {
        const value: unknown = JSON.parse(raw);
        if (value && typeof value === 'object') lines.push({ ref: `${day}.ndjson:${index + 1}`, value: value as Record<string, unknown> });
      } catch { /* a line cut short by a crash: left out */ }
    });
    return lines;
  }

  return {
    /** Adds a line to today's journal. */
    append(entry: JournalEntry): Promise<void> {
      return queue(() => write(journalDir, tuning.journalDayMaxBytes, entry));
    },
    /** Adds findings to today's findings. */
    addFindings(findings: readonly NoticeFinding[]): Promise<void> {
      return queue(async () => { for (const finding of findings) await write(findingsDir, tuning.findingsDayMaxBytes, { kind: 'finding', finding }); });
    },
    /** A day's journal, in the order written. */
    async read(day: string): Promise<JournalLine[]> {
      await chain;
      const lines = await readLines(path.join(journalDir, `${day}.ndjson`), day);
      return lines.flatMap(({ ref, value }): JournalLine[] => {
        if (value.kind === 'signal' && value.signal && typeof value.signal === 'object') return [{ ref, entry: { kind: 'signal', signal: value.signal as ModuleSignal } }];
        if (value.kind === 'notice' && value.event && typeof value.event === 'object' && typeof value.receivedAt === 'string') {
          return [{ ref, entry: { kind: 'notice', receivedAt: value.receivedAt, event: value.event as NoticeEvent } }];
        }
        if (value.kind === 'catalog' && Array.isArray(value.notices) && typeof value.receivedAt === 'string') {
          return [{ ref, entry: { kind: 'catalog', receivedAt: value.receivedAt, notices: value.notices as NoticeCatalogEntry[] } }];
        }
        if (value.kind === 'capped' && typeof value.at === 'string') return [{ ref, entry: { kind: 'capped', at: value.at } }];
        return [];
      });
    },
    /** A day's findings. */
    async findings(day: string): Promise<NoticeFinding[]> {
      await chain;
      const lines = await readLines(path.join(findingsDir, `${day}.ndjson`), day);
      return lines.flatMap(({ value }) => (value.kind === 'finding' && value.finding && typeof value.finding === 'object' ? [value.finding as NoticeFinding] : []));
    },
    /** Takes away the days past the retention; returns how many files went. */
    async prune(): Promise<number> {
      await chain;
      const oldest = dayBefore(dayOf(now()), tuning.retentionDays - 1);
      let removed = 0;
      for (const dir of [journalDir, findingsDir, reportsDir]) {
        const names = await readdir(dir).catch(() => [] as string[]);
        for (const name of names) {
          const day = DAY_FILE.exec(name)?.[1];
          if (!day || day >= oldest) continue;
          await rm(path.join(dir, name), { force: true });
          sizes.delete(path.join(dir, name));
          removed += 1;
        }
      }
      return removed;
    },
    /** Writes a day's analysis report (analyze.ts), in place of the one before. */
    async writeReport(day: string, report: object): Promise<void> {
      await mkdir(reportsDir, { recursive: true, mode: 0o700 });
      const file = path.join(reportsDir, `${day}.json`);
      await writeFile(`${file}.tmp`, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    },
    /** A day's analysis report as written, or null. */
    async report(day: string): Promise<unknown> {
      const text = await readFile(path.join(reportsDir, `${day}.json`), 'utf8').catch(() => null);
      if (text === null) return null;
      try { return JSON.parse(text) as unknown; } catch { return null; }
    },
    /** The latest day with an analysis report, or null. */
    async latestReportDay(): Promise<string | null> {
      const names = await readdir(reportsDir).catch(() => [] as string[]);
      return names.flatMap((name) => { const day = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1]; return day ? [day] : []; }).sort().at(-1) ?? null;
    },
    /** Once every write so far is on disk. */
    flush(): Promise<void> {
      return chain;
    },
    today(): string {
      return dayOf(now());
    },
  };
}
