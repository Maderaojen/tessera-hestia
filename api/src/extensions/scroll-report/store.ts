import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ScrollReport } from '../../contract/scrollReport.js';

/** How many are kept: the oldest go. */
export const MAX_SCROLL_REPORTS = 50;

export type ScrollReportStore = { save(report: ScrollReport): Promise<void> };

/** One file a report, `<time>-<id>.json`, so their names sort by time; only on this host. */
export function scrollReportStore(dir: string, max = MAX_SCROLL_REPORTS): ScrollReportStore {
  return {
    async save(report) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const name = `${report.at.replace(/[:.]/g, '-')}-${report.id}.json`;
      const file = path.join(dir, name);
      await writeFile(`${file}.tmp`, `${JSON.stringify(report)}\n`, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
      const kept = (await readdir(dir)).filter((entry) => entry.endsWith('.json')).sort();
      for (const old of kept.slice(0, Math.max(0, kept.length - max))) await rm(path.join(dir, old), { force: true });
    },
  };
}
