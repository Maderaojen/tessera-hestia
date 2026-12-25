import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SECRET_ENV_NAMES } from '../../src/programs/child-env.js';
import { forgeAdapter, readChecks, runsOfChecks } from '../../src/git/pr-checks.js';

// gh runs with the host's environment so it finds its own login, but never
// with the API's login secrets (programs/child-env.ts, Q-T1041): a fake gh first on
// PATH writes down the environment it was given.

describe("gh never sees the API's login secrets (Q-T1041)", () => {
  let dir = '';
  let env: NodeJS.ProcessEnv = {};
  const seen = () => readFile(path.join(dir, 'env.txt'), 'utf8');

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'pr-checks-env-'));
    const gh = path.join(dir, 'gh');
    await writeFile(gh, `#!/bin/sh\nenv > '${path.join(dir, 'env.txt')}'\necho '[]'\n`);
    await chmod(gh, 0o755);
    env = { PATH: `${dir}:/usr/bin:/bin`, ...Object.fromEntries(SECRET_ENV_NAMES.map((name) => [name, `secret-${name}`])) };
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  function expectClean(text: string) {
    expect(text).toContain('GH_PROMPT_DISABLED=1');
    for (const name of SECRET_ENV_NAMES) expect(text).not.toContain(`${name}=`);
  }

  it('reading checks', async () => {
    expect(await forgeAdapter(env)!.checks(dir, 'feature/a')).toEqual({ state: 'none' });
    expectClean(await seen());
  });

  it('finding the pull request', async () => {
    await forgeAdapter(env)!.find(dir, 'feature/a');
    expectClean(await seen());
  });

  it('re-arming auto-merge', async () => {
    expect(await forgeAdapter(env)!.rearm(dir, 'feature/a', 'merge')).toEqual({ ok: true });
    expectClean(await seen());
  });
});

// A cancelled check is no verdict (ADR 0122 D12: a run replaced by a newer push sent its passed ticket back to the AI).
describe('checks as gh says them', () => {
  it('a cancelled check is not a failure; one that failed still is', () => {
    expect(readChecks('[{"bucket":"cancel","name":"pr / checks"},{"bucket":"pass","name":"pr / queue"}]')).toEqual({ state: 'cancelled', cancelled: ['pr / checks'] });
    expect(readChecks('[{"bucket":"cancel","name":"a"},{"bucket":"fail","name":"b"}]')).toEqual({ state: 'failed', failed: ['b'] });
    expect(readChecks('[{"bucket":"cancel","name":"a"},{"bucket":"pending","name":"b"}]')).toEqual({ state: 'pending' });
  });

  it('finds the runs of the checks named, each once', () => {
    const rows = JSON.stringify([
      { name: 'pr / queue', bucket: 'fail', link: 'https://github.com/o/r/actions/runs/49483483343/job/1' },
      { name: 'pr / checks', bucket: 'pass', link: 'https://github.com/o/r/actions/runs/49483483343/job/2' },
      { name: 'other', bucket: 'fail', link: 'https://github.com/o/r/actions/runs/7/job/3' },
    ]);
    expect(runsOfChecks(rows, ['pr / queue', 'pr / checks'])).toEqual(['49483483343']);
    expect(runsOfChecks(rows, ['nothing'])).toEqual([]);
    expect(runsOfChecks('not json', ['pr / queue'])).toEqual([]);
  });
});

describe('running checks again and turning auto-merge off', () => {
  let dir = '';
  let env: NodeJS.ProcessEnv = {};
  const calls = async () => (await readFile(path.join(dir, 'calls.txt'), 'utf8')).trim().split('\n');

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'pr-checks-rerun-'));
    const gh = path.join(dir, 'gh');
    const rows = JSON.stringify([{ name: 'pr / queue', bucket: 'fail', link: 'https://github.com/o/r/actions/runs/42/job/1' }]);
    await writeFile(gh, `#!/bin/sh\necho "$*" >> '${path.join(dir, 'calls.txt')}'\nif [ "$1" = pr ] && [ "$2" = checks ]; then echo '${rows}'; fi\n`);
    await chmod(gh, 0o755);
    env = { PATH: `${dir}:/usr/bin:/bin` };
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('reruns the failed jobs of the run a check is in', async () => {
    expect(await forgeAdapter(env)!.rerun(dir, 'ticket/a', ['pr / queue'])).toEqual({ ok: true, runs: 1 });
    expect(await calls()).toEqual(['pr checks ticket/a --json name,bucket,link', 'run rerun 42 --failed']);
  });

  it('says so when no run has the checks named', async () => {
    expect(await forgeAdapter(env)!.rerun(dir, 'ticket/a', ['pr / checks'])).toEqual({ ok: false, step: 'none' });
  });

  it('turns auto-merge off', async () => {
    expect(await forgeAdapter(env)!.disableAuto(dir, 'ticket/a')).toEqual({ ok: true });
    expect(await calls()).toEqual(['pr merge ticket/a --disable-auto']);
  });

  it('is switched off with the rest', () => {
    expect(forgeAdapter({ HESTIA_PR_CHECKS: 'off' })).toBeNull();
  });
});
