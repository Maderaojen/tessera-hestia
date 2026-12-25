import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SECRET_ENV_NAMES } from '../src/programs/child-env.js';
import { launchDetached } from '../src/host-platform/browser.js';
import { sshdTestOutput } from '../src/ssh-access/sshdTest.js';

// Programs the API (and `hestia`, which reads the same .env) starts never
// get its login secrets (programs/child-env.ts, Q-T1041): a fake program writes down
// the environment it was given.

describe("programs started without an env of their own don't get the login secrets (Q-T1041)", () => {
  let dir = '';
  let program = '';
  let out = '';

  beforeEach(async () => {
    for (const name of SECRET_ENV_NAMES) vi.stubEnv(name, `secret-${name}`);
    dir = await mkdtemp(path.join(tmpdir(), 'child-env-spawns-'));
    out = path.join(dir, 'env.txt');
    program = path.join(dir, 'program');
    await writeFile(program, `#!/bin/sh\nenv > '${out}.tmp' && mv '${out}.tmp' '${out}'\n`);
    await chmod(program, 0o755);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  function expectClean(text: string) {
    expect(text).toMatch(/^PATH=/m);
    for (const name of SECRET_ENV_NAMES) expect(text).not.toContain(`${name}=`);
  }

  it('sshd -T', async () => {
    await sshdTestOutput(program);
    expectClean(await readFile(out, 'utf8'));
  });

  it("the browser's opener", async () => {
    expect(await launchDetached({ file: program, args: [] })).toBe(true);
    // Detached: done once the file it writes in one move is there.
    const text = await vi.waitFor(() => readFile(out, 'utf8'), { timeout: 10_000, interval: 50 });
    expectClean(text);
  });
});
