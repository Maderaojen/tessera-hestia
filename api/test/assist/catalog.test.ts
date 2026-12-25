import { describe, expect, it } from 'vitest';
import { assistLaunchOptions } from '../../src/assist/catalog.js';
import type { LaunchProfile } from '../../src/runtimes/launch-profile.js';

// The accounts AI assist (and so the recaps) can run on.

describe('assistLaunchOptions', () => {
  const profile = (id: string, provider: LaunchProfile['provider'], runtimeId?: LaunchProfile['runtimeId']): LaunchProfile => (
    id.startsWith('janus')
      ? { id, provider, runtimeId, label: id, source: 'janus', profileName: id.split(':')[1]!, home: '/h', conversationRoot: '/h/c', executable: '/bin/janus' }
      : { id, provider, runtimeId: runtimeId!, label: id, source: 'native', executable: '/bin/x', args: ['--secret-arg'] }
  );

  it('offers Codex and Claude Code accounts only, without their executables', () => {
    const options = assistLaunchOptions([
      profile('native:claude', 'claude', 'claude-code'),
      profile('native:codex', 'codex', 'codex-cli'),
      profile('native:agy', 'gemini', 'agy'),
      profile('janus:personal', 'claude', 'claude-code'),
      profile('janus:work', 'codex'),
      profile('janus:g', 'gemini', 'agy'),
    ]);
    expect(options.map((option) => option.id)).toEqual(['native:claude', 'native:codex', 'janus:personal', 'janus:work']);
    expect(JSON.stringify(options)).not.toMatch(/\/bin|secret-arg|\/h/);
  });
});

