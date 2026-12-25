// Which transcripts the start's re-read (turns.ts backfillRevisedTurns) has
// read with the parser as it is now: STATE_DIR/turn-rereads.json, each
// conversation's transcript as it was then (path, size, time). The parser is
// told by its own files' contents (providers/, turns.ts), so one changed
// reads everything once more with nothing to remember to bump. A record
// missing, broken or of another parser reads everything.
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import { STATE_DIR } from '../config.js';

const recordPath = () => path.join(STATE_DIR, 'turn-rereads.json');
const HERE = path.dirname(fileURLToPath(import.meta.url));

export type RereadRecord = {
  /** Whether this parser read the conversation's transcript as it is now; if not, it is noted as read from here on. */
  has(conversationId: string, file: string): Promise<boolean>;
  /** Not read after all: read again at the next start. */
  forget(conversationId: string): void;
  save(): Promise<void>;
};

async function parserFingerprint(): Promise<string> {
  const providers = path.join(HERE, '..', 'providers');
  const own = (await readdir(providers)).filter((name) => /\.[jt]s$/.test(name) && !name.endsWith('.d.ts')).sort().map((name) => path.join(providers, name));
  const turns = (await readdir(HERE)).filter((name) => /^turns\.[jt]s$/.test(name)).map((name) => path.join(HERE, name));
  const hash = createHash('sha256');
  for (const file of [...own, ...turns]) hash.update(path.basename(file)).update(await readFile(file));
  return hash.digest('hex');
}

async function saved(parser: string): Promise<Record<string, string>> {
  try {
    const record = JSON.parse(await readFile(recordPath(), 'utf-8')) as { parser?: unknown; read?: unknown };
    return record.parser === parser && record.read && typeof record.read === 'object' ? record.read as Record<string, string> : {};
  } catch {
    return {};
  }
}

export async function openRereadRecord(): Promise<RereadRecord> {
  const parser = await parserFingerprint();
  const before = await saved(parser);
  // Only the conversations asked about are kept: one deleted leaves the record with its session.
  const read = new Map<string, string>();
  return {
    async has(conversationId, file) {
      const info = await stat(file).catch(() => null);
      if (!info) return false;
      const stamp = `${info.size}:${info.mtimeMs}:${file}`;
      read.set(conversationId, stamp);
      return before[conversationId] === stamp;
    },
    forget: (conversationId) => { read.delete(conversationId); },
    save: () => writeFileAtomic(recordPath(), `${JSON.stringify({ parser, read: Object.fromEntries(read) })}\n`, { mode: 0o600 })
      .catch((err: unknown) => console.warn('[turns] turn_rereads_not_saved: every transcript is read again at the next start', err)),
  };
}
