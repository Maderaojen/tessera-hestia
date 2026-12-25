// 測試：啟動的設定放進檔案，打進 shell 的那一行只帶路徑（runtimes/launch-settings-file.ts）
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeCodeRuntime } from '../src/runtimes/claude-code.js';
import { buildLaunchCommand } from '../src/runtimes/launch.js';
import { addLaunchSettings } from '../src/runtimes/launch-settings.js';
import { launchSettingsFile, settingsByFile } from '../src/runtimes/launch-settings-file.js';
import { launchCommandLine } from '../src/multiplexer/tmux/launch-line.js';
import type { LaunchProfileSnapshot } from '../src/records/types.js';

const claude: LaunchProfileSnapshot = {
  id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', source: 'native',
  home: '/home/test/.claude', conversationRoot: '/home/test/.claude/projects', args: [],
  delegate: { kind: 'native', executable: 'claude' },
};
const DAY = 24 * 60 * 60_000;

let dirs: string[] = [];
let off: (() => void)[] = [];
const tempDir = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'launch-settings-'));
  dirs.push(dir);
  return path.join(dir, 'launch-settings');
};
afterEach(() => {
  for (const undo of off) undo();
  off = [];
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
  vi.restoreAllMocks();
});

describe('a launch\'s settings in a file', () => {
  it('pass the hooks by path, and the typed line stays short however many there are', () => {
    const hook = (n: number) => ({ hooks: [{ type: 'command', command: `'/very/long/path/to/node' '/very/long/path/to/hook-${n}.js' 'session-start' '/very/long/state/dir'`, timeout: 10 }] });
    off.push(addLaunchSettings('claude-code', () => ({ hooks: { SessionStart: [1, 2, 3, 4, 5, 6].map(hook), Stop: [7, 8, 9].map(hook) } })));
    const argv = buildLaunchCommand(claudeCodeRuntime, claude, '/p', { kind: 'fresh' })!.argv;
    const value = argv[argv.indexOf('--settings') + 1]!;
    expect(value.startsWith('{')).toBe(false);
    expect((JSON.parse(readFileSync(value, 'utf8')) as { hooks: { SessionStart: unknown[] } }).hooks.SessionStart).toHaveLength(6);
    // Under the terminal's line limit (tmux/launch-line.ts CANONICAL_LINE_BYTES).
    expect(Buffer.byteLength(launchCommandLine(argv))).toBeLessThan(1024);
  });

  it('keep the same settings in the same file, readable only by this user', () => {
    const dir = tempDir();
    const a = launchSettingsFile('{"a":1}', dir)!;
    expect(launchSettingsFile('{"a":1}', dir)).toBe(a);
    expect(launchSettingsFile('{"a":2}', dir)).not.toBe(a);
    expect(readFileSync(a, 'utf8')).toBe('{"a":1}');
    expect(statSync(a).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('remove files unused for a month, and keep one used again', () => {
    const dir = tempDir();
    const now = Date.now();
    const used = launchSettingsFile('{"used":1}', dir, now)!;
    const stale = launchSettingsFile('{"stale":1}', dir, now)!;
    utimesSync(used, new Date(now - 20 * DAY), new Date(now - 20 * DAY));
    utimesSync(stale, new Date(now - 40 * DAY), new Date(now - 40 * DAY));
    // Used again an hour later: its time is refreshed.
    launchSettingsFile('{"used":1}', dir, now + 60 * 60_000);
    expect(statSync(used).mtimeMs).toBeGreaterThan(now);
    // The next day's first launch prunes the one unused for a month.
    launchSettingsFile('{"x":1}', dir, now + DAY);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(used)).toBe(true);
  });

  it('stay on the command line when the file can\'t be written', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const parent = tempDir();
    writeFileSync(parent, 'not a folder');
    expect(launchSettingsFile('{"a":1}', path.join(parent, 'x'))).toBeNull();
    expect(settingsByFile(['--settings', '{"a":1}'], '--settings', () => null)).toEqual(['--settings', '{"a":1}']);
  });

  it('leave a value that is already a path, and other flags, as they are', () => {
    const write = () => '/written.json';
    expect(settingsByFile(['--settings', '/mine.json', '--x', '{"a":1}'], '--settings', write)).toEqual(['--settings', '/mine.json', '--x', '{"a":1}']);
    expect(settingsByFile(['--permission-mode', 'auto', '--settings', '{"a":1}'], '--settings', write)).toEqual(['--permission-mode', 'auto', '--settings', '/written.json']);
  });
});
