import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { UpkeepJournalEntry } from '../../contract/upkeep.js';
import { JOURNAL_KEPT } from './budget.js';

// What the clear-ups removed, kept on the host (a line per clear-up that did
// something) so a restart — the memory one included — doesn't lose it.
// The file stays under 2 × JOURNAL_KEPT lines.

export class Journal {
  private entries: UpkeepJournalEntry[] = [];
  private loaded: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  /** What earlier runs kept; an entry added meanwhile waits for it, so neither is lost. */
  load(): Promise<void> {
    this.loaded = readFile(this.file, 'utf-8').catch(() => '').then((text) => {
      const kept = text.split('\n').flatMap((line) => {
        try {
          return line ? [JSON.parse(line) as UpkeepJournalEntry] : [];
        } catch {
          return [];
        }
      });
      this.entries = [...kept, ...this.entries].slice(-JOURNAL_KEPT);
    });
    return this.loaded;
  }

  /** Newest first. */
  recent(count: number): UpkeepJournalEntry[] {
    return this.entries.slice(-count).reverse();
  }

  async add(entry: UpkeepJournalEntry): Promise<void> {
    await this.loaded;
    this.entries.push(entry);
    await mkdir(path.dirname(this.file), { recursive: true });
    if (this.entries.length > 2 * JOURNAL_KEPT) {
      this.entries = this.entries.slice(-JOURNAL_KEPT);
      await writeFile(this.file, this.entries.map((item) => `${JSON.stringify(item)}\n`).join(''));
      return;
    }
    await appendFile(this.file, `${JSON.stringify(entry)}\n`);
  }
}
