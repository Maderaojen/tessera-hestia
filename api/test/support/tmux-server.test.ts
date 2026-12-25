import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { endTmuxServer, hasTmux, tmuxSocketPath } from './tmux-server.js';

describe.skipIf(!hasTmux)('a test’s own tmux server, ended', () => {
  it('stops running and leaves no socket file behind', () => {
    const name = `hestia-end-test-${randomUUID().slice(0, 8)}`;
    execFileSync('tmux', ['-L', name, '-f', '/dev/null', 'new-session', '-d', '-s', 's', '/bin/sh']);
    expect(existsSync(tmuxSocketPath(name))).toBe(true);
    endTmuxServer(name);
    expect(() => execFileSync('tmux', ['-L', name, 'list-sessions'], { stdio: 'ignore' })).toThrow();
    expect(existsSync(tmuxSocketPath(name))).toBe(false);
  });

  it('is quiet about a server that never started', () => {
    expect(() => endTmuxServer(`hestia-end-test-${randomUUID().slice(0, 8)}`)).not.toThrow();
  });
});
