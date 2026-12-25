import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { runCommand } from '../host-platform/shared.js';
import type { CommandRunner } from '../host-platform/types.js';
import { UUID_SHAPE } from '../records/ids.js';
import { codexAdapter } from '../providers/codex.js';
import { findCodexInputBox } from '../providers/codex-input-box.js';
import { stripAnsi, undimmedText } from '../providers/pane-ansi.js';
import { readFirstRecord } from '../providers/jsonl.js';
import { inspectProcess } from './process-evidence.js';
import { exitWhenReady, trustedOnlyWithin } from './move-in.js';
import type { IdentityObservation, MoveInStrategy, OutsideConversationRef, OutsideHolder, OutsideHome, OutsideIdentity } from './types.js';

// A Codex CLI running in a tmux Hestia didn't open (external-tmux/).
//
// Started by the user, Codex usually runs without --no-daemon: with the
// app-server daemon running (Codex Desktop's, or the one Codex 0.164 keeps),
// the thread's writer lock is held by the daemon, not the pane's process
// (0.163.0 TUI on a 0.164.0 daemon, 2026-10-24), so the process can't be
// tied to one thread. Then the folder's recent rollouts are offered for the
// user to pick from. The daemon also keeps the thread open long after the
// TUI exits (over 9 minutes, 0.164.0), so a Hestia resume of its own
// (--no-daemon) would meet "open in another app". Verified instead
// (2026-10-24, cli-version-alignment.md): `codex resume <id>` without
// --no-daemon and without any -c attaches to that same daemon, which carries
// the thread on — the same rollout, appended to, read by Hestia as before —
// so a daemon-held thread is resumed through the daemon (resumeLaunch), and
// there is only ever one writer.

// The thread-lock evidence was verified on these (codex-cli.ts
// observeCodexSession; the daemon's, daemonThreadFor, on 0.167.0 and
// 0.169.0 TUIs with a 0.169.0 daemon, 2026-11-15).
export const CODEX_MOVE_IN_VERSIONS = { from: '0.160.0', through: '0.169.0' };
// lstart is to the second: a thread started in the TUI's first second still counts.
const START_SLACK_MS = 1_000;
const DAEMON_ARGS = /(?:^|\s|\/)codex\s+app-server\b/;

const CANDIDATE_DAYS = 7;
const MAX_CANDIDATES = 5;
const LSOF_TIMEOUT_MS = 5_000;

/** The rollouts of the last `days` days whose session_meta names `cwd`, newest first. */
async function recentRollouts(root: string, cwd: string, profileId: string, now: number, days = CANDIDATE_DAYS): Promise<(OutsideConversationRef & { mtime: number })[]> {
  const found: (OutsideConversationRef & { mtime: number })[] = [];
  const seen = new Set<string>();
  for (let offset = -1; offset < days; offset += 1) {
    const [year, month, date] = new Date(now - offset * 86_400_000).toISOString().slice(0, 10).split('-');
    const dir = path.join(root, year!, month!, date!);
    if (seen.has(dir)) continue;
    seen.add(dir);
    let names: string[];
    try { names = await readdir(dir); } catch { continue; }
    for (const name of names) {
      const match = /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(name);
      if (!match || !UUID_SHAPE.test(match[1]!)) continue;
      const file = path.join(dir, name);
      const first = await readFirstRecord(file) as { type?: unknown; payload?: { id?: unknown; cwd?: unknown } } | null;
      if (first?.type !== 'session_meta' || typeof first.payload?.cwd !== 'string' || path.resolve(first.payload.cwd) !== path.resolve(cwd)) continue;
      const mtime = await stat(file).then((s) => s.mtimeMs, () => null);
      if (mtime === null) continue;
      found.push({ providerSessionId: match[1]!.toLowerCase(), file, profileId, mtime });
    }
  }
  return found;
}

/**
 * Whether Codex's input box (the last "› " line above its footer) holds no
 * typed text: its placeholder ("Ask Codex to do anything") is dim. Read from
 * 0.163.0 captures (test/fixtures/outside-panes/). null when there is no box.
 */
export function readCodexInputEmpty(ansiPane: string): boolean | null {
  const raw = ansiPane.split('\n');
  const plain = raw.map((line) => stripAnsi(line).replace(/\s+$/, ''));
  const found = findCodexInputBox(plain);
  if (!found) return null;
  const { at: box, end } = found;
  // The box's own lines: up to the footer, whose lines start with two spaces.
  for (let i = box; i < end; i += 1) {
    if (i > box && /^ {2}\S/.test(plain[i]!)) break;
    let text = undimmedText(raw[i]!).text;
    if (i === box) text = text.replace(/^[^›]*›/, '');
    if (text.replace(/[\s\u00a0]/g, '') !== '') return false;
  }
  return true;
}

/** The CLI's version, from its executable's path (…/releases/0.163.0-<target>/bin/codex); null when it can't be read. */
export function codexVersionFromPath(exe: string | null): string | null {
  return exe ? /\/releases\/(\d+\.\d+\.\d+)[-/]/.exec(exe)?.[1] ?? null : null;
}

export type CodexHolderDeps = { run?: CommandRunner; argsOf?: (pid: number) => Promise<string | null> };

async function psArgs(pid: number): Promise<string | null> {
  try { return (await runCommand('ps', ['-o', 'args=', '-p', String(pid)])).trim() || null; } catch { return null; }
}

/** Who holds a thread's writer lock besides `exceptPid`: nobody, Codex's app-server daemon, another process, or null when it can't be told. */
export async function codexThreadHolder(
  input: { providerSessionId: string; homes: readonly Pick<OutsideHome, 'home'>[]; exceptPid?: number }, deps: CodexHolderDeps = {},
): Promise<OutsideHolder> {
  const run = deps.run ?? runCommand;
  const argsOf = deps.argsOf ?? psArgs;
  if (!UUID_SHAPE.test(input.providerSessionId)) return null;
  let unknown = false;
  const holders: number[] = [];
  for (const { home } of input.homes) {
    const lock = path.join(home, 'thread-writer-locks', `${input.providerSessionId.toLowerCase()}.lock`);
    // A lock file nobody has open is what a killed CLI leaves (0.163.0): not held.
    if (!(await stat(lock).then(() => true, () => false))) continue;
    try {
      // -t: pids only. Exits 1 with nothing printed when nobody has it open.
      const out = await run('lsof', ['-t', '-w', '--', lock], { timeoutMs: LSOF_TIMEOUT_MS });
      for (const line of out.split('\n')) if (line.trim() && Number(line.trim()) !== input.exceptPid) holders.push(Number(line.trim()));
    } catch (error) {
      const { code, stdout } = error as { code?: unknown; stdout?: unknown };
      if (code === 1 && !String(stdout ?? '').trim()) continue;
      unknown = true;
    }
  }
  if (holders.length) {
    const args = await Promise.all(holders.map(argsOf));
    return args.every((line) => line !== null && DAEMON_ARGS.test(line)) ? 'daemon' : 'other';
  }
  return unknown ? null : 'none';
}

export type DaemonThreadDeps = CodexHolderDeps & { listLocks?: (home: string) => Promise<string[]> };

async function lockIds(home: string): Promise<string[]> {
  try {
    return (await readdir(path.join(home, 'thread-writer-locks'))).flatMap((name) => {
      const id = /^(.+)\.lock$/.exec(name)?.[1];
      return id && UUID_SHAPE.test(id) ? [id.toLowerCase()] : [];
    });
  } catch { return []; }
}

/**
 * The thread a TUI on the app-server daemon holds, told for sure or not at
 * all. Such a TUI (the user's plain `codex`: no --no-daemon, no -c) holds no
 * thread lock itself; the daemon holds it, and nothing ties the TUI's
 * process to it (Codex 0.167.0 TUI on a 0.169.0 daemon, 2026-11-15,
 * cli-version-alignment.md). What is known: the TUI starts its thread right
 * after it starts (its folder trusted), the daemon holds that thread's lock
 * while the TUI is open (and long after it exits), and the rollout's first
 * record (session_meta, written with the first message) has the thread's
 * own start (`payload.timestamp`), folder (`cwd`) and client
 * (`originator: codex-tui`). So: the daemon-held threads in `cwd`, started
 * by a TUI since this process started; exactly one counts. Two (`/new`,
 * another TUI in the same folder since) or none: not told.
 */
export async function daemonThreadFor(
  input: { pid: number; cwd: string; homes: readonly OutsideHome[]; startedAtMs: number }, deps: DaemonThreadDeps = {},
): Promise<{ status: 'resolved'; conversation: OutsideConversationRef } | { status: 'none' | 'many' }> {
  const found: OutsideConversationRef[] = [];
  for (const home of input.homes) {
    for (const id of await (deps.listLocks ?? lockIds)(home.home)) {
      const lookup = await codexAdapter.locateSessionFile({
        cwd: input.cwd, providerSessionId: id, launchedAfter: new Date(0).toISOString(), conversationRoot: home.conversationRoot,
      });
      if (lookup.status !== 'resolved') continue;
      const meta = (await readFirstRecord(lookup.file) as { payload?: { timestamp?: unknown; originator?: unknown } } | null)?.payload;
      const started = typeof meta?.timestamp === 'string' ? Date.parse(meta.timestamp) : Number.NaN;
      if (!(started >= input.startedAtMs - START_SLACK_MS)) continue;
      if (meta?.originator !== undefined && meta.originator !== 'codex-tui') continue;
      if (await codexThreadHolder({ providerSessionId: id, homes: [home], exceptPid: input.pid }, deps) !== 'daemon') continue;
      found.push({ providerSessionId: id, file: lookup.file, profileId: home.profileId });
    }
  }
  if (found.length === 1) return { status: 'resolved', conversation: found[0]! };
  return { status: found.length ? 'many' : 'none' };
}

/**
 * A resume through the daemon (LaunchProfileSnapshot.attach): the pane's
 * own process holds no lock there, so the resume counts once the daemon
 * holds the very thread asked for, the pane's process being a live Codex
 * holding none. One that came up on its own instead holds the lock itself.
 */
export async function observeCodexDaemonResume(
  input: { pid: number; home: string; expected: string }, observe: (input: { pid: number; home: string }) => Promise<IdentityObservation>, deps: CodexHolderDeps = {},
): Promise<IdentityObservation> {
  const own = await observe({ pid: input.pid, home: input.home });
  if (own.status === 'resolved' || own.status === 'pending') return own;
  if (!/holds 0 thread locks/.test(own.reason)) return own;
  const holder = await codexThreadHolder({ providerSessionId: input.expected, homes: [{ home: input.home }], exceptPid: input.pid }, deps);
  return holder === 'daemon'
    ? { status: 'resolved', providerSessionId: input.expected.toLowerCase(), evidence: 'daemon_thread_lock' }
    : { status: 'pending', reason: `daemon_does_not_hold_thread (${holder ?? 'unknown'})` };
}

// `observe`: codex-cli.ts observeCodexSession (passed in, so this file doesn't import the driver).
export function createCodexMoveIn(deps: {
  observe: (input: { pid: number; home: string }) => Promise<IdentityObservation>;
  run?: CommandRunner;
  argsOf?: (pid: number) => Promise<string | null>;
  now?: () => number;
  exeOf?: (pid: number) => Promise<string | null>;
  startedAtOf?: (pid: number) => Promise<number | null>;
  listLocks?: (home: string) => Promise<string[]>;
}): MoveInStrategy {
  const observeCodexSession = deps.observe;
  const now = deps.now ?? Date.now;
  const exeOf = deps.exeOf ?? (async (pid: number) => {
    const inspection = await inspectProcess(pid, (view) => view.exe);
    return inspection.status === 'observed' ? inspection.value : null;
  });
  const startedAtOf = deps.startedAtOf ?? (async (pid: number) => {
    const inspection = await inspectProcess(pid, (view) => view.startedAtMs);
    return inspection.status === 'observed' ? inspection.value : null;
  });
  async function identify({ pid, cwd, homes }: { pid: number; cwd: string; homes: OutsideHome[] }): Promise<OutsideIdentity> {
    let holdsNone = homes.length > 0;
    for (const home of homes) {
      const observation = await observeCodexSession({ pid, home: home.home });
      if (observation.status !== 'unobservable' || !/holds 0 thread locks/.test(observation.reason)) holdsNone = false;
      if (observation.status !== 'resolved') continue;
      const lookup = await codexAdapter.locateSessionFile({
        cwd, providerSessionId: observation.providerSessionId, launchedAfter: new Date(0).toISOString(), conversationRoot: home.conversationRoot,
      });
      if (lookup.status === 'resolved') {
        return { status: 'resolved', conversation: { providerSessionId: observation.providerSessionId, file: lookup.file, profileId: home.profileId }, cwd, evidence: 'thread_lock' };
      }
    }
    // A TUI on the daemon: its thread, when it can be told for sure.
    const startedAtMs = holdsNone ? await startedAtOf(pid).catch(() => null) : null;
    let notStarted = false;
    if (startedAtMs !== null) {
      const daemon = await daemonThreadFor({ pid, cwd, homes, startedAtMs }, { run: deps.run, argsOf: deps.argsOf, listLocks: deps.listLocks });
      if (daemon.status === 'resolved') return { status: 'resolved', conversation: daemon.conversation, cwd, evidence: 'daemon_thread_lock', heldBy: 'daemon' };
      notStarted = daemon.status === 'none';
    }
    const found = (await Promise.all(homes.map((home) => recentRollouts(home.conversationRoot, cwd, home.profileId, now())))).flat();
    const candidates = found.sort((a, b) => b.mtime - a.mtime).slice(0, MAX_CANDIDATES).map(({ mtime: _mtime, ...ref }) => ref);
    // A TUI on the daemon that no thread since it started belongs to: nothing sent to it yet.
    return notStarted ? { status: 'candidates', candidates, reason: 'daemon_no_new_thread', notStarted: true } : { status: 'candidates', candidates, reason: 'no_thread_lock' };
  }
  return {
    kind: 'resume',
    supportedVersions: CODEX_MOVE_IN_VERSIONS,
    async findConversation(input) {
      const [identity, exe] = await Promise.all([identify(input), exeOf(input.pid).catch(() => null)]);
      return trustedOnlyWithin({ ...identity, version: codexVersionFromPath(exe) }, CODEX_MOVE_IN_VERSIONS);
    },
    inputEmpty: readCodexInputEmpty,
    // 0.156.1–0.169.0: C-c exits at an idle prompt.
    exitPlan: exitWhenReady({ by: 'key', key: 'C-c' }),
    releaseCheck: {
      timeoutMs: 90_000,
      holder: (input) => codexThreadHolder(input, { run: deps.run, argsOf: deps.argsOf }),
    },
    resumeLaunch: (holder) => (holder === 'daemon' ? 'daemon' : 'embedded'),
  };
}
