import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CLAUDE_MOVE_IN_VERSIONS, claudeProjectDirName, createClaudeMoveIn, parseClaudePidFile } from '../src/runtimes/claude-outside.js';
import { CODEX_MOVE_IN_VERSIONS, codexThreadHolder, codexVersionFromPath, createCodexMoveIn, daemonThreadFor, observeCodexDaemonResume, readCodexInputEmpty } from '../src/runtimes/codex-outside.js';
import { buildCodexResume, codexCliRuntime } from '../src/runtimes/codex-cli.js';
import { agyRuntime } from '../src/runtimes/agy.js';
import { buildLaunchCommand } from '../src/runtimes/launch.js';
import { versionWithin } from '../src/runtimes/move-in.js';
import type { MoveInStrategy } from '../src/runtimes/types.js';
import { readClaudeInputEmpty } from '../src/providers/claude-suggestion.js';
import type { OutsideHome } from '../src/runtimes/types.js';

type Resume = Extract<MoveInStrategy, { kind: 'resume' }>;
const claude = (deps: Parameters<typeof createClaudeMoveIn>[0] = {}) => createClaudeMoveIn(deps) as Resume;
const codex = (deps: Parameters<typeof createCodexMoveIn>[0]) => createCodexMoveIn({ exeOf: async () => '/x/releases/0.163.0-aarch64-apple-darwin/bin/codex', startedAtOf: async () => null, ...deps }) as Resume;
const find = (strategy: Resume, input: { pid: number; paneId: string; cwd: string; homes: OutsideHome[] }) => strategy.findConversation({ args: '', ...input });

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'outside-panes');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), 'utf8');

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function scratch(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hestia-outside-'));
  dirs.push(dir);
  return dir;
}

const ID = '60b0002e-474c-4264-9609-b462b98b465b';
const OTHER = '1c5d1a7f-599d-4126-ab55-4c2f69f62866';

// The shape Claude Code 2.1.310 writes (only the fields read; values made up).
function pidFile(pid: number, sessionId: string, cwd: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ pid, sessionId, cwd, startedAt: 1792822511751, version: '2.1.310', kind: 'interactive', entrypoint: 'cli', tmux: 'user1:@0.%0', status: 'idle', ...extra });
}

function claudeHome(): { home: OutsideHome; root: string } {
  const root = scratch();
  const home = { profileId: 'native:claude', home: path.join(root, '.claude'), conversationRoot: path.join(root, '.claude', 'projects') };
  mkdirSync(path.join(home.home, 'sessions'), { recursive: true });
  return { home, root };
}

function transcript(home: OutsideHome, cwd: string, id: string, mtime?: Date): string {
  const dir = path.join(home.conversationRoot, claudeProjectDirName(cwd));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  writeFileSync(file, '{}\n');
  if (mtime) utimesSync(file, mtime, mtime);
  return file;
}

describe('Claude Code pid files', () => {
  it('reads the fields it trusts and nothing of another pid or shape', () => {
    expect(parseClaudePidFile(pidFile(6207, ID, '/w/p'), 6207)).toEqual({ pid: 6207, sessionId: ID, cwd: '/w/p', tmuxPane: '%0', tmuxSession: 'user1', status: 'idle', version: '2.1.310' });
    expect(parseClaudePidFile(pidFile(6207, ID, '/w/p'), 6208)).toBeNull();
    expect(parseClaudePidFile(pidFile(6207, 'not-a-uuid', '/w/p'), 6207)).toBeNull();
    expect(parseClaudePidFile(pidFile(6207, ID, 'relative'), 6207)).toBeNull();
    expect(parseClaudePidFile(pidFile(6207, ID, '/w/p', { kind: 'print' }), 6207)).toBeNull();
    // `claude -p` writes one too, kind interactive but entrypoint sdk-cli (2.1.325): no screen anyone is in.
    expect(parseClaudePidFile(pidFile(6207, ID, '/w/p', { entrypoint: 'sdk-cli' }), 6207)).toBeNull();
    expect(parseClaudePidFile(pidFile(6207, ID, '/w/p', { entrypoint: 'cli' }), 6207)?.sessionId).toBe(ID);
    expect(parseClaudePidFile('{', 6207)).toBeNull();
    expect(parseClaudePidFile(pidFile(6207, ID, '/w/p', { tmux: undefined }), 6207)?.tmuxPane).toBeNull();
  });

  it('names the project folder the way Claude Code does', () => {
    expect(claudeProjectDirName('/private/tmp/claude-501/-Users-x/a.b_c')).toBe('-private-tmp-claude-501--Users-x-a-b-c');
  });

  it('resolves the conversation the pid file names, in the pane it names', async () => {
    const { home } = claudeHome();
    const file = transcript(home, '/w/p', ID);
    writeFileSync(path.join(home.home, 'sessions', '6207.json'), pidFile(6207, ID, '/w/p'));
    // A key file beside it is never read: an unreadable one makes no difference.
    writeFileSync(path.join(home.home, 'sessions', '6207.abc.key'), 'secret', { mode: 0o000 });
    const outside = claude({ alive: () => true });
    expect(await find(outside, { pid: 6207, paneId: '%0', cwd: '/elsewhere', homes: [home] })).toEqual({
      status: 'resolved', conversation: { providerSessionId: ID, file, profileId: 'native:claude' }, cwd: '/w/p', evidence: 'pid_file', version: '2.1.310',
    });
  });

  it('on a version the pid file wasn\'t verified on, offers its answer as the first candidate instead', async () => {
    const { home } = claudeHome();
    const file = transcript(home, '/w/p', ID);
    writeFileSync(path.join(home.home, 'sessions', '6207.json'), pidFile(6207, ID, '/w/p', { version: '2.2.0' }));
    expect(await find(claude(), { pid: 6207, paneId: '%0', cwd: '/w/p', homes: [home] })).toEqual({
      status: 'candidates', candidates: [{ providerSessionId: ID, file, profileId: 'native:claude' }], reason: 'unverified_version_2.2.0', version: '2.2.0',
    });
    writeFileSync(path.join(home.home, 'sessions', '6207.json'), pidFile(6207, ID, '/w/p', { version: undefined }));
    expect((await find(claude(), { pid: 6207, paneId: '%0', cwd: '/w/p', homes: [home] })).status).toBe('candidates');
  });

  it('distrusts a pid file that names another pane, and offers the folder\'s other recent conversations', async () => {
    const { home } = claudeHome();
    const now = Date.now();
    transcript(home, '/w/p', ID, new Date(now - 60_000));
    const newer = transcript(home, '/w/p', OTHER, new Date(now - 1_000));
    transcript(home, '/w/p', '7b3cd8fc-94ef-4dcc-a579-0c3e7f92276e', new Date(now - 30 * 86_400_000));
    writeFileSync(path.join(home.home, 'sessions', '6207.json'), pidFile(6207, ID, '/w/p', { tmux: 'x:@1.%3' }));
    const outside = claude({ alive: (pid) => pid === 6207, now: () => now });
    const identity = await find(outside, { pid: 6207, paneId: '%0', cwd: '/w/p', homes: [home] });
    // ID is still held open by the (other pane's) live process, the week-old one is too old.
    expect(identity).toEqual({ status: 'candidates', candidates: [{ providerSessionId: OTHER, file: newer, profileId: 'native:claude' }], reason: 'no_pid_file', version: null });
  });

  it('has nothing to continue for a CLI that was never sent a message', async () => {
    const { home } = claudeHome();
    writeFileSync(path.join(home.home, 'sessions', '6207.json'), pidFile(6207, ID, '/w/p'));
    const identity = await find(claude(), { pid: 6207, paneId: '%0', cwd: '/w/p', homes: [home] });
    expect(identity).toEqual({ status: 'candidates', candidates: [], reason: 'pid_file_without_transcript', notStarted: true, version: '2.1.310' });
  });

  it('tells whether another live process still holds the conversation', async () => {
    const { home } = claudeHome();
    writeFileSync(path.join(home.home, 'sessions', '6207.json'), pidFile(6207, ID, '/w/p'));
    const alive = new Set([6207]);
    const outside = claude({ alive: (pid) => alive.has(pid) });
    expect(await outside.releaseCheck.holder({ providerSessionId: ID, homes: [home] })).toBe('other');
    expect(await outside.releaseCheck.holder({ providerSessionId: ID, homes: [home], exceptPid: 6207 })).toBe('none');
    alive.clear();
    expect(await outside.releaseCheck.holder({ providerSessionId: ID, homes: [home] })).toBe('none');
  });

  it('types /exit only at an idle, empty input box, and always resumes on its own', () => {
    const outside = claude();
    expect(outside.exitPlan('ready')).toEqual({ by: 'text', text: '/exit' });
    for (const activity of ['input', 'replying', 'waiting', 'unknown'] as const) expect(outside.exitPlan(activity)).toEqual({ by: 'user' });
    expect(outside.resumeLaunch('other')).toBe('embedded');
    expect(CLAUDE_MOVE_IN_VERSIONS).toEqual({ from: '2.1.304', through: '2.1.330' });
  });
});

describe('input box readings (captures with attributes)', () => {
  it('Claude 2.1.310: empty after a reply, typed text, the dim first-start placeholder', () => {
    expect(readClaudeInputEmpty(fixture('claude.idle-empty.2.1.310.ansi.txt'))).toBe(true);
    expect(readClaudeInputEmpty(fixture('claude.draft.2.1.310.ansi.txt'))).toBe(false);
    const rule = '─'.repeat(40);
    expect(readClaudeInputEmpty(`${rule}\n\x1b[39m❯ \x1b[2mTry "fix typecheck errors"\x1b[0m\n${rule}\n`)).toBe(true);
    expect(readClaudeInputEmpty('no box here')).toBeNull();
  });

  it('Codex 0.163.0: the dim placeholder is empty, typed text is not', () => {
    expect(readCodexInputEmpty(fixture('codex.idle-empty.0.163.0.ansi.txt'))).toBe(true);
    expect(readCodexInputEmpty(fixture('codex.draft.0.163.0.ansi.txt'))).toBe(false);
    expect(readCodexInputEmpty('plain shell\n$ ')).toBeNull();
  });
});

describe('Codex outside a Hestia tmux', () => {
  const THREAD = '01a16c8e-093e-7690-8512-4d0d3cb0c420';

  function codexHome(): OutsideHome {
    const root = scratch();
    return { profileId: 'native:codex', home: root, conversationRoot: path.join(root, 'sessions') };
  }

  function rollout(home: OutsideHome, id: string, cwd: string, at: Date): string {
    const [y, m, d] = at.toISOString().slice(0, 10).split('-');
    const dir = path.join(home.conversationRoot, y!, m!, d!);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `rollout-2026-10-24T14-16-50-${id}.jsonl`);
    writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload: { id, session_id: id, cwd } })}\n`);
    utimesSync(file, at, at);
    return file;
  }

  it('offers the folder\'s recent rollouts when the thread lock is on the daemon', async () => {
    const home = codexHome();
    const now = Date.now();
    const file = rollout(home, THREAD, '/w/p', new Date(now - 5_000));
    rollout(home, '01a16c8e-093e-7690-8512-4d0d3cb0c421', '/w/other', new Date(now - 4_000));
    const outside = codex({ observe: async () => ({ status: 'unobservable', reason: 'holds 0 thread locks (need exactly 1)' }), now: () => now });
    expect(await find(outside, { pid: 1234, paneId: '%1', cwd: '/w/p', homes: [home] })).toEqual({
      status: 'candidates', candidates: [{ providerSessionId: THREAD, file, profileId: 'native:codex' }], reason: 'no_thread_lock', version: '0.163.0',
    });
  });

  it('resolves the thread its process holds the lock of', async () => {
    const home = codexHome();
    // Filed under the thread's own day (its UUIDv7 time): the lookup probes
    // only the days around it, so today's folder stops being found once
    // the id is two days old.
    const file = rollout(home, THREAD, '/w/p', new Date(Number.parseInt(THREAD.replace(/-/g, '').slice(0, 12), 16)));
    const outside = codex({ observe: async () => ({ status: 'resolved', providerSessionId: THREAD, evidence: 'process_thread_lock' }) });
    expect(await find(outside, { pid: 1234, paneId: '%1', cwd: '/w/p', homes: [home] })).toEqual({
      status: 'resolved', conversation: { providerSessionId: THREAD, file, profileId: 'native:codex' }, cwd: '/w/p', evidence: 'thread_lock', version: '0.163.0',
    });
    // Its version can't be told: the user confirms.
    const unknown = codex({ observe: async () => ({ status: 'resolved', providerSessionId: THREAD, evidence: 'process_thread_lock' }), exeOf: async () => null });
    expect((await find(unknown, { pid: 1234, paneId: '%1', cwd: '/w/p', homes: [home] })).status).toBe('candidates');
  });

  it('tells who holds the thread lock: nobody, the app-server daemon, another process, or can\'t tell', async () => {
    const home = codexHome();
    mkdirSync(path.join(home.home, 'thread-writer-locks'));
    writeFileSync(path.join(home.home, 'thread-writer-locks', `${THREAD}.lock`), '');
    const lsof = (out: string) => async () => out;
    const daemonArgs = async () => '/u/.codex/packages/app-server-daemon/releases/0.164.0-aarch64-apple-darwin/bin/codex app-server --listen unix:// --managed-daemon';
    expect(await codexThreadHolder({ providerSessionId: THREAD, homes: [home] }, { run: lsof('33848\n'), argsOf: daemonArgs })).toBe('daemon');
    expect(await codexThreadHolder({ providerSessionId: THREAD, homes: [home] }, { run: lsof('48308\n'), argsOf: async () => 'codex resume --no-daemon x' })).toBe('other');
    expect(await codexThreadHolder({ providerSessionId: THREAD, homes: [home], exceptPid: 48308 }, { run: lsof('48308\n') })).toBe('none');
    const free = async () => { throw Object.assign(new Error('exit 1'), { code: 1, stdout: '' }); };
    expect(await codexThreadHolder({ providerSessionId: THREAD, homes: [home] }, { run: free })).toBe('none');
    const noLsof = async () => { throw Object.assign(new Error('spawn lsof ENOENT'), { code: 'ENOENT' }); };
    expect(await codexThreadHolder({ providerSessionId: THREAD, homes: [home] }, { run: noLsof })).toBeNull();
    // No lock file at all (or one a killed CLI left that nobody has open): nobody.
    expect(await codexThreadHolder({ providerSessionId: '01a16c8e-093e-7690-8512-4d0d3cb0c499', homes: [home] }, { run: noLsof })).toBe('none');
  });

  it('presses C-c only at an idle, empty input box, and resumes through the daemon that holds the thread', () => {
    const outside = codex({ observe: async () => ({ status: 'pending', reason: 'x' }) });
    expect(outside.exitPlan('ready')).toEqual({ by: 'key', key: 'C-c' });
    expect(outside.exitPlan('input')).toEqual({ by: 'user' });
    expect(outside.resumeLaunch('daemon')).toBe('daemon');
    for (const holder of ['none', 'other', null] as const) expect(outside.resumeLaunch(holder)).toBe('embedded');
  });

  it('reads its version from the executable\'s path', () => {
    expect(codexVersionFromPath('/Users/u/.codex/packages/standalone/releases/0.163.0-aarch64-apple-darwin/bin/codex')).toBe('0.163.0');
    expect(codexVersionFromPath('/usr/local/bin/codex')).toBeNull();
    expect(codexVersionFromPath(null)).toBeNull();
  });

  it('a resume through the daemon: no --no-daemon and no -c (it would take it off the daemon)', () => {
    expect(buildCodexResume(THREAD, '/w/p', { attach: 'daemon' })).toEqual({ argv: ['codex', 'resume', '-C', '/w/p', THREAD], providerSessionId: THREAD, omitUpdateCheckArgs: true });
    expect(buildCodexResume(THREAD, '/w/p').argv).toContain('--no-daemon');
    const profile = { id: 'native:codex', provider: 'codex' as const, runtimeId: 'codex-cli' as const, source: 'native' as const, home: '/h', conversationRoot: '/h/sessions', args: [], delegate: { kind: 'native' as const, executable: 'codex' } };
    const daemon = buildLaunchCommand(codexCliRuntime, { ...profile, attach: 'daemon' }, '/w/p', { kind: 'resume', providerSessionId: THREAD })!;
    expect(daemon.argv).toEqual(['env', 'CODEX_HOME=/h', 'codex', 'resume', '-C', '/w/p', THREAD]);
    const own = buildLaunchCommand(codexCliRuntime, profile, '/w/p', { kind: 'resume', providerSessionId: THREAD })!;
    expect(own.argv).toEqual(expect.arrayContaining(['--no-daemon', '-c', 'check_for_update_on_startup=false']));
  });

  it('counts a resume through the daemon once the daemon holds that very thread', async () => {
    const home = codexHome();
    mkdirSync(path.join(home.home, 'thread-writer-locks'));
    writeFileSync(path.join(home.home, 'thread-writer-locks', `${THREAD}.lock`), '');
    const none = async () => ({ status: 'unobservable' as const, reason: 'holds 0 thread locks (need exactly 1)' });
    const daemonArgs = async () => 'codex app-server --listen unix:// --managed-daemon';
    expect(await observeCodexDaemonResume({ pid: 60524, home: home.home, expected: THREAD }, none, { run: async () => '33848\n', argsOf: daemonArgs }))
      .toEqual({ status: 'resolved', providerSessionId: THREAD, evidence: 'daemon_thread_lock' });
    expect((await observeCodexDaemonResume({ pid: 60524, home: home.home, expected: THREAD }, none, { run: async () => { throw Object.assign(new Error('1'), { code: 1, stdout: '' }); } })).status).toBe('pending');
    // It came up on its own instead: its own lock decides, as for any resume.
    const own = async () => ({ status: 'resolved' as const, providerSessionId: THREAD, evidence: 'process_thread_lock' });
    expect(await observeCodexDaemonResume({ pid: 60524, home: home.home, expected: THREAD }, own)).toEqual({ status: 'resolved', providerSessionId: THREAD, evidence: 'process_thread_lock' });
  });
});

describe('a plain codex on the app-server daemon (0.167.0 TUI, 0.169.0 daemon)', () => {
  // The head of the rollout such a TUI's first message left (2026-11-15):
  // session_meta (account ids and instructions removed, cwd /w/p) and that
  // turn's boundaries.
  const SAMPLE = fixture('codex.rollout-daemon-thread.0.167.0.jsonl');
  const SAMPLE_ID = '01a1dfd6-661f-7190-9fe1-62d5c6627340';
  const THREAD_START = Date.parse('2026-11-15T15:32:12.532Z');
  // The TUI's process started 33 s before its thread (the folder's trust question in between).
  const TUI_START = THREAD_START - 33_000;
  const DAEMON = '/u/.codex/packages/app-server-daemon/releases/0.169.0-aarch64-apple-darwin/bin/codex app-server --listen unix:// --analytics-default-enabled --managed-daemon';

  function home(): OutsideHome {
    const root = scratch();
    mkdirSync(path.join(root, 'thread-writer-locks'));
    return { profileId: 'native:codex', home: root, conversationRoot: path.join(root, 'sessions') };
  }
  /** A thread like the sample's: its lock and its rollout, with `meta` over the sample's session_meta. */
  function thread(at: OutsideHome, id: string, meta: Record<string, unknown> = {}): string {
    writeFileSync(path.join(at.home, 'thread-writer-locks', `${id}.lock`), '');
    const [first, ...rest] = SAMPLE.trimEnd().split('\n');
    const head = JSON.parse(first!) as { payload: Record<string, unknown> };
    head.payload = { ...head.payload, id, session_id: id, ...meta };
    const dir = path.join(at.conversationRoot, '2026', '11', '15');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `rollout-2026-11-15T23-32-12-${id}.jsonl`);
    writeFileSync(file, `${[JSON.stringify(head), ...rest].join('\n')}\n`);
    return file;
  }
  // lsof on a lock: the daemon (pid 32884) holds every lock here.
  const daemonHolds = { run: async () => '32884\n', argsOf: async () => DAEMON };

  it('resolves the one thread the daemon holds in the folder, started since the TUI did', async () => {
    const at = home();
    const file = thread(at, SAMPLE_ID);
    expect(await daemonThreadFor({ pid: 54232, cwd: '/w/p', homes: [at], startedAtMs: TUI_START }, daemonHolds))
      .toEqual({ status: 'resolved', conversation: { providerSessionId: SAMPLE_ID, file, profileId: 'native:codex' } });
  });

  it('tells nothing for sure otherwise', async () => {
    const SECOND = '01a1dfd8-9079-7e33-9e34-1613053fa9c8';
    // Started before this TUI (another TUI's, still held after it exited).
    let at = home();
    thread(at, SAMPLE_ID);
    expect((await daemonThreadFor({ pid: 1, cwd: '/w/p', homes: [at], startedAtMs: THREAD_START + 5_000 }, daemonHolds)).status).toBe('none');
    // Another folder; another client (Codex Desktop); not on the daemon.
    expect((await daemonThreadFor({ pid: 1, cwd: '/w/other', homes: [at], startedAtMs: TUI_START }, daemonHolds)).status).toBe('none');
    at = home();
    thread(at, SAMPLE_ID, { originator: 'Codex Desktop' });
    expect((await daemonThreadFor({ pid: 1, cwd: '/w/p', homes: [at], startedAtMs: TUI_START }, daemonHolds)).status).toBe('none');
    at = home();
    thread(at, SAMPLE_ID);
    expect((await daemonThreadFor({ pid: 1, cwd: '/w/p', homes: [at], startedAtMs: TUI_START }, { run: async () => '48308\n', argsOf: async () => 'codex' })).status).toBe('none');
    // Two since it started (/new, or another TUI in the same folder): neither.
    thread(at, SECOND, { timestamp: new Date(THREAD_START + 60_000).toISOString() });
    expect((await daemonThreadFor({ pid: 1, cwd: '/w/p', homes: [at], startedAtMs: TUI_START }, daemonHolds)).status).toBe('many');
    // Its first message not sent yet: no rollout, nothing to find.
    at = home();
    writeFileSync(path.join(at.home, 'thread-writer-locks', `${SAMPLE_ID}.lock`), '');
    expect((await daemonThreadFor({ pid: 1, cwd: '/w/p', homes: [at], startedAtMs: TUI_START }, daemonHolds)).status).toBe('none');
  });

  it('a TUI holding no lock itself gets that thread, held by the daemon, within the verified versions', async () => {
    expect(versionWithin('0.167.0', CODEX_MOVE_IN_VERSIONS)).toBe(true);
    const at = home();
    const file = thread(at, SAMPLE_ID);
    const none = async () => ({ status: 'unobservable' as const, reason: 'holds 0 thread locks (need exactly 1)' });
    const strategy = (exe: string) => codex({ observe: none, ...daemonHolds, exeOf: async () => exe, startedAtOf: async () => TUI_START });
    expect(await find(strategy('/u/.codex/packages/standalone/releases/0.167.0-aarch64-apple-darwin/bin/codex'), { pid: 54232, paneId: '%1', cwd: '/w/p', homes: [at] })).toEqual({
      status: 'resolved', conversation: { providerSessionId: SAMPLE_ID, file, profileId: 'native:codex' }, cwd: '/w/p', evidence: 'daemon_thread_lock', heldBy: 'daemon', version: '0.167.0',
    });
    // A version it wasn't verified on: only a candidate.
    expect((await find(strategy('/u/.codex/packages/standalone/releases/0.170.0-aarch64-apple-darwin/bin/codex'), { pid: 54232, paneId: '%1', cwd: '/w/p', homes: [at] })).status).toBe('candidates');
  });
});

describe('CLIs whose conversations can\'t be continued yet', () => {
  it('Agy only offers a new session in the folder', () => {
    expect(agyRuntime.moveIn).toEqual({ kind: 'open_here_only', reason: 'resume_unsupported' });
  });
});

describe('verified version ranges', () => {
  it('inclusive, and never for a version that can\'t be read', () => {
    const range = { from: '2.1.304', through: '2.1.310' };
    expect(versionWithin('2.1.304', range)).toBe(true);
    expect(versionWithin('2.1.310', range)).toBe(true);
    expect(versionWithin('2.1.311', range)).toBe(false);
    expect(versionWithin('2.0.999', range)).toBe(false);
    expect(versionWithin(null, range)).toBe(false);
    expect(versionWithin('dev', range)).toBe(false);
  });
});
