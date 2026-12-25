import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { groupDeploys, liveOf, parseDeployLine, parseDeployLog } from '../../src/contract/deployLog.js';

// The deploy log line format (v1) the timeline and the ledger read: what
// rollout's history becomes in the backend's adapter (src/deploys/rollout.ts,
// its own sample in test/deploys/rollout.test.ts). The sample here is the
// format's first writer's (dev-platform host-deploy's samples/deploys.v1.jsonl,
// copied as it was; host-deploy no longer deploys Hestia's dev, 2026-12-21,
// ADR 0132), kept because it has every result in it.
const SAMPLE = fileURLToPath(new URL('../fixtures/deploy-log/deploys.v1.jsonl', import.meta.url));

describe('the deploy log, v1 (compatibility)', () => {
  it('reads every line of the real sample, all six results', async () => {
    const { lines, skipped } = parseDeployLog(await readFile(SAMPLE, 'utf8'));
    expect(skipped).toBe(0);
    expect(lines.length).toBeGreaterThanOrEqual(8);
    expect(new Set(lines.map((line) => line.result))).toEqual(new Set(['live', 'verifying', 'unverified', 'retrying', 'rolled_back', 'broken']));
    for (const line of lines) {
      expect(line.project).toBe('hestia-dev');
      expect(Number.isNaN(Date.parse(line.at))).toBe(false);
      expect(Number.isNaN(Date.parse(line.started))).toBe(false);
    }
  });

  it('one deploy per commit and start, as its latest line has it, newest first', async () => {
    const deploys = groupDeploys(parseDeployLog(await readFile(SAMPLE, 'utf8')).lines);
    // verifying → live is one deploy; a retry that started again is another.
    const first = deploys.find((deploy) => deploy.to.startsWith('6d5fa70'));
    expect(first).toMatchObject({ result: 'live', started: '2026-11-23T01:00:12Z', at: '2026-11-23T01:03:40Z' });
    expect(deploys.filter((deploy) => deploy.to.startsWith('6d5fa70'))).toHaveLength(1);
    expect(deploys.filter((deploy) => deploy.to.startsWith('9c0e1f2')).map((deploy) => deploy.result)).toEqual(['live', 'retrying']);
    const starts = deploys.map((deploy) => Date.parse(deploy.started));
    expect([...starts].sort((a, b) => b - a)).toEqual(starts);
    expect(deploys.find((deploy) => deploy.result === 'rolled_back')?.step).toBe('health');
  });

  it('skips a line of another version, or not JSON, and counts it', () => {
    const good = '{"v":1,"at":"2026-11-23T01:00:00Z","host":"h","project":"p","from":null,"to":"abcdef1","result":"live","started":"2026-11-23T00:59:00Z"}';
    const { lines, skipped } = parseDeployLog([good, '{"v":2,"at":"x"}', 'not json', '', '{"v":1,"result":"exploded"}'].join('\n'));
    expect(lines).toHaveLength(1);
    expect(skipped).toBe(3);
    expect(parseDeployLine(good)).toMatchObject({ from: null, to: 'abcdef1', host: 'h' });
  });
});

// What the ledger reads (ADR 0122): the commit up now, from the same sample.
describe('the commit up now', () => {
  it('is the newest line\'s `to` when that is up, else its `from`', async () => {
    const { lines } = parseDeployLog(await readFile(SAMPLE, 'utf8'));
    const live = liveOf(lines);
    expect(live).not.toBeNull();
    const newest = [...lines].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1)!;
    expect(live!.commit).toBe(['live', 'verifying', 'unverified'].includes(newest.result) ? newest.to : newest.from);
    const at = '2026-12-15T00:00:00Z';
    const base = { at, host: 'h', project: 'p', started: at, from: 'a'.repeat(40), to: 'b'.repeat(40) };
    expect(liveOf([{ ...base, result: 'rolled_back' }])).toEqual({ commit: 'a'.repeat(40), at, result: 'rolled_back' });
    expect(liveOf([{ ...base, result: 'unverified' }])).toEqual({ commit: 'b'.repeat(40), at, result: 'unverified' });
    expect(liveOf([])).toBeNull();
  });
});
