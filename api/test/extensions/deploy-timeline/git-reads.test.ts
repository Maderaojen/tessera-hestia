import { execFileSync } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { issueSessionToken } from '../../../src/auth/index.js';
import { createDeployTimelineModule } from '../../../src/extensions/deploy-timeline/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { createApp } from '../../../src/server.js';
import { stubModuleHost } from '../../support/module-host.js';
import { git as run } from '../../support/git-repo.js';

// The timeline is asked again every few seconds while it is in sight, and
// each pull request no ticket carried has its page from the checkout's
// remote: read once a pull request, that was `git remote` and a `get-url`
// per remote for each of them, every time (hundreds of git processes a
// minute on dev, 2026-12-10, Q-T1054). What a request runs must not grow
// with how many pull requests it shows.

const made: string[] = [];
afterAll(async () => { await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true }))); });

// A checkout with `count` pull requests merged GitHub's way after its first
// commit, two remotes, and one live deploy that brought them all.
async function checkoutWith(count: number) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'timeline-git-'));
  made.push(root);
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  run(repo, 'commit', '-q', '--allow-empty', '-m', 'start');
  const from = run(repo, 'rev-parse', 'HEAD');
  for (let n = 1; n <= count; n += 1) {
    run(repo, 'checkout', '-q', '-b', `b${n}`);
    run(repo, 'commit', '-q', '--allow-empty', '-m', `work ${n}`);
    run(repo, 'checkout', '-q', 'main');
    run(repo, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${n} from o/b${n}\n\nPR ${n}`, `b${n}`);
  }
  const to = run(repo, 'rev-parse', 'HEAD');
  run(repo, 'remote', 'add', 'origin', 'https://github.com/o/r');
  run(repo, 'remote', 'add', 'pulsar', 'ssh://pulsar/work/r.git');
  const line = { at: '2026-12-10T01:00:00Z', host: 'quasar', project: 't', from, to, result: 'live' as const, started: '2026-12-10T00:59:00Z' };
  const host = stubModuleHost({ git: createModuleHost().git });
  const app = createApp({ modules: [createDeployTimelineModule(host, { name: 't', log: async () => ({ lines: [line], skipped: 0 }), dir: async (name) => (name === 't' ? repo : null), upstream: 'main', stages: async () => [] })] });
  return { app, from };
}

// The processes started while `act` runs.
async function spawnsDuring(act: () => Promise<unknown>): Promise<number> {
  let count = 0;
  const heard = () => { count += 1; };
  subscribe('child_process', heard);
  try {
    await act();
  } finally {
    unsubscribe('child_process', heard);
  }
  return count;
}

describe('the git the deploy timeline runs', () => {
  it('does not grow with the pull requests a request shows', async () => {
    const token = issueSessionToken();
    const counts: number[] = [];
    for (const size of [2, 8]) {
      const { app, from } = await checkoutWith(size);
      const ask = () => request(app).get(`/api/deploy-timeline?running=${from.slice(0, 7)}`).set('Authorization', `Bearer ${token}`);
      const first = await ask();
      expect(first.status).toBe(200);
      expect(first.body.deploys[0].pullRequests).toHaveLength(size);
      expect(first.body.deploys[0].pullRequests[0]).toMatchObject({ number: 1, url: 'https://github.com/o/r/pull/1', commits: [{ subject: 'work 1' }] });
      expect(first.body.running).toMatchObject({ state: 'older' });
      // Asked again, as the app does while the timeline is in sight.
      counts.push(await spawnsDuring(async () => { expect((await ask()).status).toBe(200); }));
    }
    expect(counts[1]).toBe(counts[0]);
    // The remote once, the queue once, whether the running files are older at most twice.
    expect(counts[0]).toBeLessThanOrEqual(6);
  });
});
