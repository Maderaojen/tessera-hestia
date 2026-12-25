import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { CLAUDE_SESSION_ID, claudeAdapter } from '../providers/claude.js';
import { readClaudeInputEmpty } from '../providers/claude-suggestion.js';
import { exitWhenReady, trustedOnlyWithin } from './move-in.js';
import { claudeScreenShowsBackgroundWork } from './claude-exit-menu.js';
import type { MoveInStrategy, OutsideConversationRef, OutsideHome, OutsideIdentity } from './types.js';

// A Claude Code CLI running in a tmux Hestia didn't open (external-tmux/).
//
// Claude Code keeps one file per running interactive process,
// `<config dir>/sessions/<pid>.json` (verified 2.1.304–2.1.310 on macOS,
// 2026-10-24, cli-version-alignment.md): `pid`, `sessionId` (the
// conversation it holds now: a /clear moves it to the new one at once, a
// `--resume` names the resumed one), `cwd`, `kind: "interactive"`,
// `entrypoint` (`cli` for the interactive screen; `sdk-cli` for `claude -p`,
// which writes one too and has `kind: "interactive"` all the same — 2.1.325), `status`
// (idle/busy/…), `tmux` ("<session>:@<window>.%<pane>" inside tmux) and
// more. It is written under CLAUDE_CONFIG_DIR when that is set, and removed
// when the CLI exits. Its format is not documented, so every field is
// checked and anything off falls back to the folder's recent transcripts
// for the user to pick from. Only `<pid>.json` files are ever opened: the
// `<pid>.<hash>.key` files beside them are never read.

const PID_FILE = /^(\d+)\.json$/;
const MAX_PID_FILE_BYTES = 64 * 1024;
// Candidates: the folder's transcripts written in the last week, newest first.
const CANDIDATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CANDIDATES = 5;

export type ClaudePidRecord = { pid: number; sessionId: string; cwd: string; tmuxPane: string | null; tmuxSession?: string | null; status: string | null; version: string | null };

// The pid file was read on these (and /clear, --resume checked on 2.1.310;
// the fields, `entrypoint` and when the file is written re-read on 2.1.325).
export const CLAUDE_MOVE_IN_VERSIONS = { from: '2.1.304', through: '2.1.330' };

/** A pid file's fields this reads, or null when it isn't one for `pid` in the shape verified. */
export function parseClaudePidFile(text: string, pid?: number): ClaudePidRecord | null {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  if (typeof record.pid !== 'number' || (pid !== undefined && record.pid !== pid)) return null;
  if (typeof record.sessionId !== 'string' || !CLAUDE_SESSION_ID.test(record.sessionId)) return null;
  if (typeof record.cwd !== 'string' || !path.isAbsolute(record.cwd)) return null;
  if (record.kind !== undefined && record.kind !== 'interactive') return null;
  // `claude -p` (and the SDK) run no screen: not a conversation anyone is in.
  if (typeof record.entrypoint === 'string' && record.entrypoint.startsWith('sdk')) return null;
  const tmux = typeof record.tmux === 'string' ? /\.(%\d+)$/.exec(record.tmux)?.[1] ?? null : null;
  const tmuxSession = typeof record.tmux === 'string' ? /^(.+):@\d+\.%\d+$/.exec(record.tmux)?.[1] ?? null : null;
  return {
    pid: record.pid,
    sessionId: record.sessionId.toLowerCase(),
    cwd: record.cwd,
    tmuxPane: tmux,
    tmuxSession,
    status: typeof record.status === 'string' ? record.status : null,
    version: typeof record.version === 'string' ? record.version : null,
  };
}

async function readSmall(file: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(file, 'r');
    const buffer = Buffer.alloc(MAX_PID_FILE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_PID_FILE_BYTES, 0);
    return bytesRead < MAX_PID_FILE_BYTES ? buffer.toString('utf-8', 0, bytesRead) : null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Every live Claude process's record under these homes. */
export async function livePidRecords(homes: readonly OutsideHome[], alive: (pid: number) => boolean): Promise<ClaudePidRecord[]> {
  const records: ClaudePidRecord[] = [];
  for (const { home } of homes) {
    let names: string[];
    try { names = await readdir(path.join(home, 'sessions')); } catch { continue; }
    for (const name of names) {
      const match = PID_FILE.exec(name);
      if (!match) continue;
      const text = await readSmall(path.join(home, 'sessions', name));
      const record = text && parseClaudePidFile(text, Number(match[1]));
      if (record && alive(record.pid)) records.push(record);
    }
  }
  return records;
}

/** Claude Code's project folder name for a cwd: every character but letters and digits becomes '-'. */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

async function recentTranscripts(homes: readonly OutsideHome[], cwd: string, held: ReadonlySet<string>, now: number): Promise<OutsideConversationRef[]> {
  const found: (OutsideConversationRef & { mtime: number })[] = [];
  for (const home of homes) {
    const dir = path.join(home.conversationRoot, claudeProjectDirName(cwd));
    let names: string[];
    try { names = await readdir(dir); } catch { continue; }
    for (const name of names) {
      const id = name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length).toLowerCase() : '';
      if (!CLAUDE_SESSION_ID.test(id) || held.has(id)) continue;
      const file = path.join(dir, name);
      const mtime = await stat(file).then((s) => s.mtimeMs, () => null);
      if (mtime === null || now - mtime > CANDIDATE_MAX_AGE_MS) continue;
      found.push({ providerSessionId: id, file, profileId: home.profileId, mtime });
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).slice(0, MAX_CANDIDATES).map(({ mtime: _mtime, ...ref }) => ref);
}

export function createClaudeMoveIn(deps: { alive?: (pid: number) => boolean; now?: () => number } = {}): MoveInStrategy {
  const alive = deps.alive ?? processAlive;
  const now = deps.now ?? Date.now;
  async function identify({ pid, paneId, cwd, homes }: { pid: number; paneId: string; cwd: string; homes: OutsideHome[] }): Promise<OutsideIdentity & { version: string | null }> {
    for (const home of homes) {
      const text = await readSmall(path.join(home.home, 'sessions', `${pid}.json`));
      const record = text && parseClaudePidFile(text, pid);
      if (!record) continue;
      // In tmux the CLI names its own pane: another pane's record is a stale or reused one.
      if (record.tmuxPane && record.tmuxPane !== paneId) continue;
      const lookup = await claudeAdapter.locateSessionFile({
        cwd: record.cwd, providerSessionId: record.sessionId, launchedAfter: new Date(0).toISOString(), conversationRoot: home.conversationRoot,
      });
      // A CLI that hasn't been sent anything has no transcript yet: nothing to continue.
      if (lookup.status !== 'resolved') return { status: 'candidates', candidates: [], reason: 'pid_file_without_transcript', notStarted: true, version: record.version };
      return {
        status: 'resolved',
        conversation: { providerSessionId: record.sessionId, file: lookup.file, profileId: home.profileId },
        cwd: record.cwd,
        evidence: 'pid_file',
        version: record.version,
      };
    }
    const held = new Set((await livePidRecords(homes, alive)).map((record) => record.sessionId));
    return { status: 'candidates', candidates: await recentTranscripts(homes, cwd, held, now()), reason: 'no_pid_file', version: null };
  }
  return {
    kind: 'resume',
    supportedVersions: CLAUDE_MOVE_IN_VERSIONS,
    findConversation: async (input) => trustedOnlyWithin(await identify(input), CLAUDE_MOVE_IN_VERSIONS),
    inputEmpty: readClaudeInputEmpty,
    exitPlan: exitWhenReady({ by: 'text', text: '/exit' }),
    // Its pid file says `status: "shell"` while a background shell runs
    // (2.1.310), and the screen says "· N shell(s) still running".
    async backgroundWork({ pid, homes, paneText }) {
      let status: string | null = null;
      for (const home of homes) {
        const text = await readSmall(path.join(home.home, 'sessions', `${pid}.json`));
        const record = text && parseClaudePidFile(text, pid);
        if (record) { status = record.status; break; }
      }
      if (status !== 'shell' && !claudeScreenShowsBackgroundWork(paneText)) return null;
      const count = /· (\d+) (?:shells?|tasks?|agents?)(?: still running)?\b/.exec(paneText)?.[1];
      return { count: count ? Number(count) : null };
    },
    releaseCheck: {
      timeoutMs: 90_000,
      // Another live Claude process on the same conversation; Claude has no shared background server.
      async holder({ providerSessionId, homes, exceptPid }) {
        const id = providerSessionId.toLowerCase();
        return (await livePidRecords(homes, alive)).some((record) => record.sessionId === id && record.pid !== exceptPid) ? 'other' : 'none';
      },
    },
    resumeLaunch: () => 'embedded',
  };
}
