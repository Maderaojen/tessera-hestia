// 測試：每個 Claude Code 啟動都被告知「session」是 Hestia 的工作階段（runtimes/launch-context.ts）
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentHelp } from '../src/agent-commands/help.js';
import { sessionStartAnswer } from '../src/runtimes/claude-session-start-hook.js';
import { claudeCodeRuntime } from '../src/runtimes/claude-code.js';
import { claudeLaunchContext } from '../src/runtimes/launch-context.js';
import { buildLaunchCommand } from '../src/runtimes/launch.js';
import { addLaunchSettings } from '../src/runtimes/launch-settings.js';
import type { LaunchProfileSnapshot } from '../src/records/types.js';
import { settingsOf } from './support/launch-settings.js';

const claude: LaunchProfileSnapshot = {
  id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', source: 'native',
  home: '/home/test/.claude', conversationRoot: '/home/test/.claude/projects', args: [],
  delegate: { kind: 'native', executable: 'claude' },
};
const SESSION = 'a13782f4-715f-4abc-9233-2207319a1234';

let dir: string | null = null;
let off: (() => void)[] = [];
afterEach(() => {
  for (const undo of off) undo();
  off = [];
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

function builtHook(): string {
  dir = mkdtempSync(path.join(os.tmpdir(), 'hestia-launch-context-'));
  const file = path.join(dir, "claude-session-start-hook.js");
  writeFileSync(file, '');
  return file;
}

describe('what Hestia tells every Claude Code it launches', () => {
  it('is a SessionStart hook in --settings on a fresh launch, a resume and a fork, beside a module\'s own', () => {
    const hook = builtHook();
    off.push(addLaunchSettings('claude-code', () => claudeLaunchContext(hook, 'hestia-dev', '/usr/bin/node')));
    const moduleHook = { hooks: [{ type: 'command', command: 'node /ledger.js session-start' }] };
    off.push(addLaunchSettings('claude-code', () => ({ hooks: { SessionStart: [moduleHook] } })));
    const ours = { hooks: [{ type: 'command', command: `'/usr/bin/node' '${hook}' 'hestia-dev'`, timeout: 10 }] };
    for (const intent of [{ kind: 'fresh' }, { kind: 'resume', providerSessionId: SESSION }, { kind: 'fork', fromProviderSessionId: SESSION }] as const) {
      const argv = buildLaunchCommand(claudeCodeRuntime, claude, '/p', intent)?.argv;
      expect(argv?.filter((arg) => arg === '--settings')).toHaveLength(1);
      expect(settingsOf(argv)).toEqual({ hooks: { SessionStart: [ours, moduleHook] } });
    }
  });

  it('adds nothing when the hook isn\'t built (run from source)', () => {
    expect(claudeLaunchContext('/nowhere/claude-session-start-hook.js')).toBeNull();
  });

  it('tells the CLI the user\'s session is a 工作階段 and how to find one by its name', () => {
    const answer = sessionStartAnswer('hestia-dev') as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(answer.hookSpecificOutput.hookEventName).toBe('SessionStart');
    const text = answer.hookSpecificOutput.additionalContext;
    expect(text).toContain('工作階段');
    expect(text).toContain('`hestia-dev agent find');
    expect(text).toContain('`hestia-dev agent read <id>`');
  });

  it('tells it when to use its own subagents and when hestia agent, with the same description as hestia agent --help', () => {
    const text = (sessionStartAnswer('hestia-dev') as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    expect(text).toContain('子代理');
    expect(text).toContain(agentHelp('hestia-dev', 'zh-TW'));
    // The old names only as old names, each pointing at the new one.
    expect(text).not.toMatch(/hestia-dev (?:delegate|session|conversation) \w+\b(?! →)/);
    expect(text).toContain('hestia-dev delegate start → hestia-dev agent new');
  });
});
