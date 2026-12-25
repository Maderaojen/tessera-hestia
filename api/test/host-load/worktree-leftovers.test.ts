import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SECRET_ENV_NAMES } from '../../src/programs/child-env.js';
import { sweepRemovedWorktree } from '../../src/host-load/worktree-leftovers.js';

describe("a removed worktree's leftovers go with it (tessera-fleet ADR 0015)", () => {
  it("asks tessera-fleet's sweep to clear what that worktree left", async () => {
    const asked: unknown[][] = [];
    const sweep = { program: '/bin/heavy-run', words: ['sweep'] };
    const out = await sweepRemovedWorktree('/w/app-ticket-1', { sweep, run: async (command, worktree) => { asked.push([command, worktree]); return { ok: true }; } });
    expect(out).toBe('swept');
    expect(asked).toEqual([[sweep, '/w/app-ticket-1']]);
  });

  it('does nothing on a host without tessera-fleet', async () => {
    expect(await sweepRemovedWorktree('/w/x', { sweep: null, run: async () => { throw new Error('not run'); } })).toBe('skipped');
  });

  it('logs a failure with its code and never throws', async () => {
    const lines: string[] = [];
    const out = await sweepRemovedWorktree('/w/x', { sweep: { program: '/bin/heavy-run', words: ['sweep'] }, run: async () => { throw new Error('boom'); }, log: (l) => lines.push(l) });
    expect(out).toBe('failed');
    expect(lines[0]).toMatch(/^\[worktree_sweep_failed\] \/w\/x: boom/);
  });

  describe("the sweep never sees the API's login secrets (Q-T1041)", () => {
    let dir = '';
    afterEach(async () => {
      vi.unstubAllEnvs();
      if (dir) await rm(dir, { recursive: true, force: true });
    });

    it('runs it with an environment that has none of them', async () => {
      for (const name of SECRET_ENV_NAMES) vi.stubEnv(name, `secret-${name}`);
      dir = await mkdtemp(path.join(tmpdir(), 'leftovers-env-'));
      const out = path.join(dir, 'env.txt');
      const heavyRun = path.join(dir, 'heavy-run');
      await writeFile(heavyRun, `#!/bin/sh\nenv > '${out}'\n`);
      await chmod(heavyRun, 0o755);
      expect(await sweepRemovedWorktree('/w/x', { sweep: { program: heavyRun, words: ['sweep'] } })).toBe('swept');
      const seen = await readFile(out, 'utf8');
      expect(seen).toMatch(/^PATH=/m);
      for (const name of SECRET_ENV_NAMES) expect(seen).not.toContain(`${name}=`);
    });
  });
});
