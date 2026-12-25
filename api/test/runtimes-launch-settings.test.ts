import { afterEach, describe, expect, it } from 'vitest';
import { claudeCodeRuntime, CLAUDE_YOLO_SETTINGS } from '../src/runtimes/claude-code.js';
import { codexCliRuntime } from '../src/runtimes/codex-cli.js';
import { buildLaunchCommand } from '../src/runtimes/launch.js';
import { addLaunchSettings, mergeSettings, withLaunchSettings } from '../src/runtimes/launch-settings.js';
import type { LaunchProfileSnapshot } from '../src/records/types.js';
import { settingsOf } from './support/launch-settings.js';

// What a module adds to a CLI's launches (module-host/types.ts cliSettings):
// Claude Code's --settings, one flag however many add to it.

const claude: LaunchProfileSnapshot = {
  id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', source: 'native',
  home: '/home/test/.claude', conversationRoot: '/home/test/.claude/projects', args: [],
  delegate: { kind: 'native', executable: 'claude' },
};
const codex: LaunchProfileSnapshot = {
  id: 'native:codex', provider: 'codex', runtimeId: 'codex-cli', source: 'native',
  home: '/home/test/.codex', conversationRoot: '/home/test/.codex/sessions', args: [],
  delegate: { kind: 'native', executable: 'codex' },
};
const stop = { Stop: [{ hooks: [{ type: 'command', command: 'node /hook.js stop' }] }] };

let off: (() => void)[] = [];
afterEach(() => {
  for (const undo of off) undo();
  off = [];
});

describe('settings a module adds to a launch', () => {
  it('go to Claude Code\'s fresh launches and resumes, not to a CLI without the flag', () => {
    off.push(addLaunchSettings('claude-code', () => ({ hooks: stop })));
    const fresh = buildLaunchCommand(claudeCodeRuntime, claude, '/p', { kind: 'fresh' })?.argv;
    expect(settingsOf(fresh)).toEqual({ hooks: stop });
    const resume = buildLaunchCommand(claudeCodeRuntime, claude, '/p', { kind: 'resume', providerSessionId: 'a13782f4-715f-4abc-9233-2207319a1234' })?.argv;
    expect(settingsOf(resume)).toEqual({ hooks: stop });
    off.push(addLaunchSettings('codex-cli', () => ({ hooks: stop })));
    expect(buildLaunchCommand(codexCliRuntime, codex, '/p', { kind: 'fresh' })?.argv).not.toContain('--settings');
  });

  it('join yolo\'s own settings in the one flag', () => {
    off.push(addLaunchSettings('claude-code', () => ({ hooks: stop })));
    const argv = buildLaunchCommand(claudeCodeRuntime, { ...claude, permissionMode: 'yolo' }, '/p', { kind: 'fresh' })!.argv;
    expect(argv.filter((arg) => arg === '--settings')).toHaveLength(1);
    expect(settingsOf(argv)).toEqual({ ...JSON.parse(CLAUDE_YOLO_SETTINGS), hooks: stop });
  });

  it('leave a native profile that passes its own --settings as it is', () => {
    off.push(addLaunchSettings('claude-code', () => ({ hooks: stop })));
    const argv = buildLaunchCommand(claudeCodeRuntime, { ...claude, args: ['--settings', '/mine.json'] }, '/p', { kind: 'fresh' })!.argv;
    expect(argv.filter((arg) => arg === '--settings')).toHaveLength(1);
    expect(argv).toContain('/mine.json');
  });

  it('add nothing when no one gives any, and leave out one that fails', () => {
    off.push(addLaunchSettings('claude-code', () => null));
    off.push(addLaunchSettings('claude-code', () => { throw new Error('broken'); }));
    expect(buildLaunchCommand(claudeCodeRuntime, claude, '/p', { kind: 'fresh' })?.argv).not.toContain('--settings');
  });

  it('merge hooks by event, one after another', () => {
    const prompt = { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'b' }] }] };
    expect(mergeSettings({ hooks: stop, x: 1 }, { hooks: { ...stop, ...prompt }, x: 2 })).toEqual({ hooks: { Stop: [...stop.Stop, ...stop.Stop], ...prompt }, x: 2 });
    expect(withLaunchSettings(['--permission-mode', 'auto'], '--settings', null)).toEqual(['--permission-mode', 'auto']);
  });
});
