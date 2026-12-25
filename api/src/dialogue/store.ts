import { writeFileAtomic } from '@maderaojen/json-file-store';
import { appendFile, chmod, mkdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DIALOGUE_ROOT } from '../config.js';
import { ARCHIVE_VERSION, parseArchiveLine } from '../contract/dialogueArchive.js';
import type { ConversationSegment, ManagedSession, Turn } from '../records/types.js';

// The host an archive is filed under (and names in its rows).
export const ARCHIVE_HOST = os.hostname();
const HOST = ARCHIVE_HOST;

// New archives are partitioned by managed tmux and conversation. Legacy
// provider/tmux JSONL files are intentionally left untouched. A
// conversation's other files (its recap, extensions/recap/store.ts) sit beside its
// archive under the same name with their own extension.
export function dialogueFile(
  session: Pick<ManagedSession, 'tmuxName'>,
  conversation: Pick<ConversationSegment, 'id' | 'provider'>,
  extension = '.jsonl',
): string {
  if (!conversation.provider) throw new Error('Cannot archive a turn without an immutable conversation provider');
  return path.join(DIALOGUE_ROOT, HOST, conversation.provider, encodeURIComponent(session.tmuxName), `${encodeURIComponent(conversation.id)}${extension}`);
}

// What makes a row traceable on its own, after a rename or a move (the
// rows' version and what each holds: contract/dialogueArchive.ts): ids
// first (host, project, the CLI's own session id, runtime, launch profile),
// and the transcript path only as a hint of where it was last seen —
// paths are resolved again when used, ids are what identify.
function archiveIdentity(session: ManagedSession, conversation: ConversationSegment) {
  return {
    archiveVersion: ARCHIVE_VERSION,
    host: HOST,
    projectId: session.projectId ?? null,
    providerSessionId: conversation.providerSessionId ?? null,
    runtimeId: conversation.runtimeId ?? conversation.launchProfile?.runtimeId ?? null,
    launchProfileId: conversation.launchProfile?.id ?? null,
    transcriptFile: conversation.transcript?.file ?? null,
  };
}

const appendQueues = new Map<string, Promise<void>>();

// Appends the turn, or — when this conversation already has a record at the
// same index — replaces that record if its content changed (a stored reply
// that kept growing; see sync/turns.ts diffTurns). An identical record is left
// as is, so re-archiving the same turn stays a no-op. A replacement rewrites
// the file via a temp file + rename so a crash never leaves it half-written.
export async function upsertTurn(session: ManagedSession, conversation: ConversationSegment, turn: Turn): Promise<void> {
  await upsertTurns(session, conversation, [turn]);
}

// upsertTurn for several turns in one write: when any record is replaced,
// the whole file is written once (temp file + rename), so a failure leaves
// it as it was rather than with some of the turns changed.
export async function upsertTurns(session: ManagedSession, conversation: ConversationSegment, turns: readonly Turn[]): Promise<void> {
  const file = dialogueFile(session, conversation);
  const identity = archiveIdentity(session, conversation);
  const rows = turns.map((turn) => ({
    index: turn.index,
    serialized: JSON.stringify({
      ...turn,
      sessionId: session.id,
      conversationId: conversation.id,
      tmuxName: session.tmuxName,
      cwd: session.cwd,
      provider: conversation.provider,
      ...identity,
    }),
  }));
  const previous = appendQueues.get(file) ?? Promise.resolve();
  const write = previous.then(async () => {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    let old = '';
    let exists = false;
    try { old = await readFile(file, 'utf-8'); exists = true; } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (exists) await chmod(file, 0o600);
    const lines = old.split('\n');
    const appended: string[] = [];
    let replaced = false;
    for (const row of rows) {
      const existing = lines.findIndex((line) => {
        if (!line) return false;
        const parsed = parseArchiveLine(line);
        return parsed.ok && parsed.row.conversationId === conversation.id && parsed.row.index === row.index;
      });
      if (existing === -1) {
        appended.push(row.serialized);
      } else if (lines[existing] !== row.serialized) {
        lines[existing] = row.serialized;
        replaced = true;
      }
    }
    if (!replaced) {
      if (appended.length > 0) await appendFile(file, appended.map((line) => `${line}\n`).join(''), { encoding: 'utf-8', mode: 0o600 });
      return;
    }
    const kept = lines.join('\n');
    const next = appended.length > 0 ? `${kept}${kept.endsWith('\n') || kept === '' ? '' : '\n'}${appended.map((line) => `${line}\n`).join('')}` : kept;
    await writeFileAtomic(file, next, { mode: 0o600 });
  });
  appendQueues.set(file, write.catch(() => {}));
  await write;
}
