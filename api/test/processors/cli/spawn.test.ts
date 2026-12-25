import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../../src/processors/cli/spawn.js';

// Running a CLI that someone stops waiting for (ADR 0066 §2).

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'cli-spawn-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('run', () => {
  it('a run given up on is stopped at once, its whole group with it', async () => {
    const abort = new AbortController();
    const started = Date.now();
    const exiting = run(['sh', '-c', 'sleep 30 & sleep 30'], process.env, dir, '', 60_000, abort.signal);
    setTimeout(() => abort.abort(), 50);
    const exit = await exiting;
    expect(exit).toMatchObject({ aborted: true, timedOut: false });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('one given up on before it starts never starts', async () => {
    const abort = new AbortController();
    abort.abort();
    const exit = await run(['sh', '-c', 'echo started'], process.env, dir, '', 60_000, abort.signal);
    expect(exit).toMatchObject({ aborted: true, stdout: '' });
  });

  it('without a signal it runs to the end, as before', async () => {
    const exit = await run(['sh', '-c', 'cat'], process.env, dir, 'hello', 60_000);
    expect(exit).toMatchObject({ code: 0, stdout: 'hello', aborted: false, timedOut: false });
  });
});
