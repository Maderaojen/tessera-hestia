import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import type { ConversationSegment, ManagedSession, Turn } from '../../src/records/types.js';

// For the tests of what a start does to stored turns (src/sync/turns.ts):
// a home of its own for each test with Hestia's state and dialogue
// folders in it, one session with one conversation, and the files the
// start backed up. The registry those tests read is each test's own mock.

/** An hour of 2026-12-03, as stored. */
export const at = (hour: number) => `2026-12-03T${String(hour).padStart(2, '0')}:00:00.000Z`;

/**
 * Before each test, a new HOME (named from `prefix`) with HESTIA_STATE_DIR
 * and HESTIA_DIALOGUE_ROOT in it and console warnings and errors silenced;
 * after it, all of that undone. Read the folders during a test.
 */
export function storedTurnsHome(prefix: string): { readonly home: string; readonly state: string; readonly backups: string } {
  let home = '';
  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), prefix));
    vi.stubEnv('HOME', home);
    vi.stubEnv('HESTIA_STATE_DIR', path.join(home, 'state'));
    vi.stubEnv('HESTIA_DIALOGUE_ROOT', path.join(home, 'dialogue'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });
  return {
    get home() { return home; },
    get state() { return path.join(home, 'state'); },
    get backups() { return path.join(home, 'state', 'backups'); },
  };
}

/** Session s1 with conversation c1 of `provider`, holding `turns`, its transcript `file`. */
export function sessionWith(turns: Turn[], { provider = 'claude', file = '/tmp/x.jsonl' } = {}): { session: ManagedSession; conversation: ConversationSegment } {
  const conversation = {
    id: 'c1', sequence: 1, kind: 'cli', provider, launchProfile: null, providerSessionId: 'p1', startedAt: at(0), endedAt: null,
    startReason: 'launch', endReason: null, transcript: { state: 'resolved', file, identity: 'pinned_id' },
    lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null, turns,
  } as unknown as ConversationSegment;
  const session = { id: 's1', tmuxName: 'hestia-s1', cwd: '/project', projectId: 'p', conversations: [conversation], activeConversationId: 'c1' } as unknown as ManagedSession;
  return { session, conversation };
}

/** Every file under `backups`, relative to it; none when the folder isn't there. */
export async function backupFiles(backups: string): Promise<string[]> {
  const entries = await readdir(backups, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile()).map((entry) => path.relative(backups, path.join(entry.parentPath, entry.name)));
}
