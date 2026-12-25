import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { claudeQueueGuard, findHeavyRun } from '../../src/host-load/queue-guard.js';
import { mergeSettings } from '../../src/runtimes/launch-settings.js';

// The user's Claude Code settings on a host whose bootstrap installed the guard for every config folder
// (dev-platform's install-hooks, a real sample: fixtures/dev-platform-hooks/README.md).
const globalInstall = fileURLToPath(new URL('../fixtures/dev-platform-hooks/settings.json', import.meta.url));

function userSettings(content: unknown): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'claude-settings-')), 'settings.json');
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

const noGlobalInstall = () => path.join(mkdtempSync(path.join(tmpdir(), 'no-claude-')), 'settings.json');

describe('the host queue guard in every Claude Code launch (tessera-fleet ADR 0015)', () => {
  it('runs heavy-run guard on each Bash call, never failing the command', () => {
    const settings = claudeQueueGuard("/home/me/.local/bin/heavy-run", noGlobalInstall()) as { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } };
    expect(settings.hooks.PreToolUse[0]!.matcher).toBe('Bash');
    expect(settings.hooks.PreToolUse[0]!.hooks[0]!.command).toBe("'/home/me/.local/bin/heavy-run' guard --hook || true");
  });

  it('adds nothing on a host without heavy-run', () => {
    expect(claudeQueueGuard(null, noGlobalInstall())).toBeNull();
    expect(findHeavyRun(mkdtempSync(path.join(tmpdir(), 'no-heavy-run-')))).toBeNull();
  });

  it('finds heavy-run on the search path', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bin-'));
    writeFileSync(path.join(dir, 'heavy-run'), '#!/bin/sh\n');
    chmodSync(path.join(dir, 'heavy-run'), 0o755);
    expect(findHeavyRun(['relative', dir].join(path.delimiter))).toBe(path.join(dir, 'heavy-run'));
  });

  it("sits beside the modules' PreToolUse hooks", () => {
    const ledger = { hooks: { PreToolUse: [{ matcher: 'Bash|EnterWorktree', hooks: [{ type: 'command', command: 'ledger tool' }] }] } };
    const merged = mergeSettings(ledger, claudeQueueGuard('/bin/heavy-run', noGlobalInstall())!) as { hooks: { PreToolUse: unknown[] } };
    expect(merged.hooks.PreToolUse).toHaveLength(2);
  });

  it("adds nothing when the host's bootstrap already put the guard in the user's settings, so it doesn't run twice", () => {
    expect(claudeQueueGuard('/bin/heavy-run', globalInstall)).toBeNull();
  });

  it("still adds it when the user's settings have only other hooks, or the guard without dev-platform's mark", () => {
    const others = userSettings({ hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'command -v heavy-run >/dev/null 2>&1 && heavy-run guard --hook || true' }] }],
      Stop: [{ hooks: [{ type: 'command', command: ': dev-platform-hook=heavy-run-guard; heavy-run guard --hook' }] }],
    } });
    expect(claudeQueueGuard('/bin/heavy-run', others)).not.toBeNull();
  });

  it("still adds it when the user's settings can't be read", () => {
    expect(claudeQueueGuard('/bin/heavy-run', userSettings('{ not json'))).not.toBeNull();
    expect(claudeQueueGuard('/bin/heavy-run', userSettings({ hooks: { PreToolUse: 'Bash' } }))).not.toBeNull();
  });
});
