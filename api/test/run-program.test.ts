import { afterEach, describe, expect, it, vi } from 'vitest';
import { SECRET_ENV_NAMES } from '../src/programs/child-env.js';
import { failureReason, runProgram, type ProgramFailure } from '../src/programs/run-program.js';

// The one way the backend runs a program once (programs/run-program.ts).

afterEach(() => vi.unstubAllEnvs());

describe('runProgram', () => {
  it('gives what the program printed, in its folder', async () => {
    expect(await runProgram('/bin/sh', ['-c', 'pwd; echo oops >&2'], { cwd: '/' })).toEqual({ stdout: '/\n', stderr: 'oops\n' });
  });

  it("never hands the API's login secrets to the program, whatever env the caller passes", async () => {
    for (const name of SECRET_ENV_NAMES) vi.stubEnv(name, `secret-${name}`);
    const own = (await runProgram('/usr/bin/env', [])).stdout;
    const passed = (await runProgram('/usr/bin/env', [], { env: { ...process.env, EXTRA: 'yes' } })).stdout;
    for (const name of SECRET_ENV_NAMES) {
      expect(own).not.toContain(`${name}=`);
      expect(passed).not.toContain(`${name}=`);
    }
    expect(passed).toMatch(/^EXTRA=yes$/m);
  });

  it('feeds `input` to stdin, and closes stdin otherwise so nothing waits on it', async () => {
    expect((await runProgram('/bin/cat', [], { input: 'typed' })).stdout).toBe('typed');
    expect((await runProgram('/bin/cat', [], { timeoutMs: 5_000 })).stdout).toBe('');
  });

  it("throws execFile's failure with its exit code and output, and says why for a log", async () => {
    const failure = await runProgram('/bin/sh', ['-c', 'echo partial; echo bad >&2; exit 3']).catch((error: ProgramFailure) => error);
    expect(failure).toMatchObject({ code: 3, stdout: 'partial\n', stderr: 'bad\n' });
    expect(failureReason(failure)).toBe('exit 3: bad');
  });

  it('stops a program that runs past its time', async () => {
    const failure = await runProgram('/bin/sleep', ['5'], { timeoutMs: 50 }).catch((error: ProgramFailure) => error);
    expect(failure).toMatchObject({ killed: true });
    expect(failureReason(failure)).toBe('timed out');
  });
});
