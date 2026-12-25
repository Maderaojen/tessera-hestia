import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { groupDeploys, liveOf } from '../../src/contract/deployLog.js';
import { deployLineOf, HISTORY_CACHE_MS, platformIdIn, rolloutDeploys, rolloutHistoryReader } from '../../src/deploys/rollout.js';

// The adapter to rollout's history (`rollout history <project> --json`, v 1,
// dev-platform rollout README 「輸出」). The sample is rollout's own
// (rollout/samples/history.v1.json, copied as it is, every result in it):
// when rollout changes its format, copy the new sample here and this says
// what broke.
const SAMPLE = fileURLToPath(new URL('../fixtures/rollout/history.v1.json', import.meta.url));

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'hestia-rollout-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const sample = async () => JSON.parse(await readFile(SAMPLE, 'utf8')) as Record<string, unknown>[];
/** A stand-in `rollout`: answers each call with `answer`, counts them. */
function fakeRun(answer: () => Promise<{ stdout: string }>) {
  const calls: string[][] = [];
  return { calls, run: async (command: string, args: string[]) => { calls.push([command, ...args]); return answer(); } };
}

describe("rollout's history, v1 (compatibility)", () => {
  it('reads every deploy of the real sample; held and staged are no deploys; failed reads as put back', async () => {
    const entries = await sample();
    const lines = entries.map(deployLineOf);
    expect(lines.filter((line) => line === null)).toEqual([]);
    expect(entries.filter((_, index) => lines[index] === 'none').map((entry) => entry.result)).toEqual(['staged', 'held']);
    const failed = lines[entries.findIndex((entry) => entry.result === 'failed')];
    expect(failed).toMatchObject({ result: 'rolled_back', step: 'build' });
    const results = new Set(lines.flatMap((line) => (line && line !== 'none' ? [line.result] : [])));
    expect(results).toEqual(new Set(['live', 'verifying', 'unverified', 'retrying', 'rolled_back', 'broken']));
  });

  it('one deploy per commit and start; what is up is the newest line\'s (a rollback by hand is up)', async () => {
    const { run } = fakeRun(async () => ({ stdout: await readFile(SAMPLE, 'utf8') }));
    const log = await rolloutHistoryReader({}, run)('demo');
    if ('unread' in log) throw new Error('unread');
    expect(log.skipped).toBe(0);
    const first = groupDeploys(log.lines).find((deploy) => deploy.to.startsWith('a1b2c3d'));
    expect(first).toMatchObject({ result: 'live', started: '2026-12-19T10:00:00Z', at: '2026-12-19T10:01:40Z' });
    expect(liveOf(log.lines)).toEqual({ commit: 'b2c3d4e5f60718293a4b5c6d7e8f9012345678a1', at: '2026-12-19T13:00:00Z', result: 'live' });
  });
});

describe('rolloutHistoryReader', () => {
  it('runs `rollout history <project> --json` (HESTIA_ROLLOUT_COMMAND), once per few seconds', async () => {
    let now = 1_000;
    const { run, calls } = fakeRun(async () => ({ stdout: '[]' }));
    const read = rolloutHistoryReader({ HESTIA_ROLLOUT_COMMAND: '/opt/rollout' }, run, () => now);
    await read('demo');
    await read('demo');
    expect(calls).toEqual([['/opt/rollout', 'history', 'demo', '--json']]);
    now += HISTORY_CACHE_MS;
    await read('demo');
    expect(calls).toHaveLength(2);
  });

  it('no rollout here, or a project it never deployed: no log; an answer it can\'t read: unreadable', async () => {
    const missing = Object.assign(new Error('spawn rollout ENOENT'), { code: 'ENOENT' });
    expect(await rolloutHistoryReader({}, async () => { throw missing; })('demo')).toEqual({ unread: 'missing' });
    const notPlaced = Object.assign(new Error('exit 2'), { code: 2 });
    expect(await rolloutHistoryReader({}, async () => { throw notPlaced; })('demo')).toEqual({ unread: 'missing' });
    expect(await rolloutHistoryReader({}, async () => ({ stdout: 'not json' }))('demo')).toEqual({ unread: 'unreadable' });
    expect(await rolloutHistoryReader({}, async () => ({ stdout: '{}' }))('demo')).toEqual({ unread: 'unreadable' });
  });

  it('counts what it skips: another project\'s line, a line of another version', async () => {
    const line = { v: 1, at: '2026-12-19T10:00:00Z', host: 'h', project: 'demo', from: null, to: 'a'.repeat(40), result: 'live', started: '2026-12-19T10:00:00Z' };
    const read = rolloutHistoryReader({}, async () => ({ stdout: JSON.stringify([line, { ...line, project: 'other' }, { ...line, v: 2 }]) }));
    const log = await read('demo');
    expect(log).toMatchObject({ skipped: 2 });
  });
});

describe('rolloutDeploys (ModuleHost.deploys)', () => {
  it('live(folder), of(folder): the history of the project the folder\'s platform.json names; none without one', async () => {
    const checkout = path.join(root, 'checkout');
    await mkdir(checkout);
    await writeFile(path.join(checkout, 'platform.json'), JSON.stringify({ format: 'platform-project/1', id: 'demo' }));
    const asked: string[] = [];
    const deploys = rolloutDeploys(path.join(root, 'release', 'api'), {}, async (project) => {
      asked.push(project);
      return { lines: [{ at: '2026-12-19T10:00:00Z', host: 'h', project, from: null, to: 'a'.repeat(40), result: 'live', started: '2026-12-19T10:00:00Z' }], skipped: 0 };
    });
    expect(await deploys.live(checkout)).toEqual({ commit: 'a'.repeat(40), at: '2026-12-19T10:00:00Z', result: 'live' });
    // The whole log the same way (ADR 0134); a folder that is no project has none.
    expect(await deploys.of(checkout)).toMatchObject({ lines: [{ to: 'a'.repeat(40), result: 'live' }] });
    expect(await deploys.of(root)).toEqual({ unread: 'missing' });
    expect(await deploys.live(root)).toBeNull();
    expect(asked).toEqual(['demo', 'demo']);
  });

  it('name: HESTIA_ROLLOUT_PROJECT, else the platform.json beside the release\'s api/; dir: HESTIA_DEPLOY_CHECKOUT for it', async () => {
    const release = path.join(root, 'release');
    await mkdir(path.join(release, 'api'), { recursive: true });
    await writeFile(path.join(release, 'platform.json'), JSON.stringify({ id: 'tessera-demo' }));
    const history = async () => ({ lines: [], skipped: 0 });
    const own = rolloutDeploys(path.join(release, 'api'), { HESTIA_DEPLOY_CHECKOUT: '~/work/demo' }, history);
    expect(own.name).toBe('tessera-demo');
    expect(await own.dir('tessera-demo')).toBe(path.join(os.homedir(), 'work/demo'));
    expect(await own.dir('other')).toBeNull();
    expect(rolloutDeploys(path.join(release, 'api'), { HESTIA_ROLLOUT_PROJECT: 'named' }, history).name).toBe('named');
    expect(rolloutDeploys(path.join(root, 'nowhere', 'api'), {}, history).name).toBe('');
    expect(await rolloutDeploys(path.join(release, 'api'), {}, history).dir('tessera-demo')).toBeNull();
  });

  it('platformIdIn: the id, or null for a folder without a readable one', async () => {
    await writeFile(path.join(root, 'platform.json'), '{"id": 3}');
    expect(await platformIdIn(root)).toBeNull();
    expect(await platformIdIn(path.join(root, 'none'))).toBeNull();
  });
});
