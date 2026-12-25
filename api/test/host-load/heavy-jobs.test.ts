import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { heavyJobsReader, heavyQueueReader, heavyRunStateDir, readRunRecord, readStuck, readWaiting, runIdStart, usualSeconds, waitingStarts } from '../../src/host-load/heavy-jobs.js';

// 測試：讀主機上正在跑的重工作（heavy-run 的執行紀錄）
// heavy-run's run records are host-config's format, not Hestia's: these
// lines are real ones (format v1, README 「Run records」), the folders made
// generic. A newer heavy-run that changes them fails here first.

const START = '{"v":1,"run":"20261121T010000Z-quasar-47594-66dd","host":"quasar","kind":"run-start","ts":1795222800.0,"label":"hestia tap tests","cwd":"/repo-ticket-1/web","project":"/repo","pid":47594,"slot":1,"cpus":2,"waited":212.947,"change":{"worktree":"/repo-ticket-1","branch":"ticket/1","commit":"7a0c70b25","source":"git"},"lane":"slow","identity":"6d3157df1c2583433bf47f68"}';
const PLAN = '{"v":1,"run":"20261121T010000Z-quasar-47594-66dd","host":"quasar","kind":"plan","ts":1795226450.174,"group":"taps","total":17}';
const ITEM = '{"v":1,"run":"20261121T010000Z-quasar-47594-66dd","host":"quasar","kind":"item-start","ts":1795226460.884,"group":"taps","item":"iOS, dev servers share (WebKit)","label":"iOS 手機：開發伺服器頁"}';
const END = '{"v":1,"run":"20261121T010000Z-quasar-47594-66dd","host":"quasar","kind":"run-end","ts":1795227381.277,"exit":1,"result":"fail","duration":981.277,"items":{"pass":2980,"fail":2,"skip":5,"done":2987}}';
const NAME = '20261121T010000Z-quasar-47594-66dd.jsonl';
const NOW = Date.parse('2026-11-21T03:00:00Z');

describe('a heavy-run record', () => {
  it('reads its start and whether it ended, skipping what it doesn\'t know', () => {
    expect(readRunRecord([START, PLAN, ITEM].join('\n'))).toEqual({
      label: 'hestia tap tests', cwd: '/repo-ticket-1/web', pid: 47594, startedAt: '2026-11-21T01:00:00.000Z', ended: false,
      project: '/repo', lane: 'slow', for: { worktree: '/repo-ticket-1' },
    });
    expect(readRunRecord([START, PLAN, ITEM, END].join('\n'))).toMatchObject({ ended: true, exit: 1, duration: 981.277 });
    // A line cut short, another version, an unknown kind: skipped.
    expect(readRunRecord([START, '{"v":1,"kind":"item-e', '{"v":2,"kind":"run-end"}', '{"v":1,"kind":"later"}'].join('\n'))?.ended).toBe(false);
    expect(readRunRecord('not json')).toBeNull();
    expect(readRunRecord('{"v":1,"kind":"run-start","cwd":"relative","pid":1,"ts":1}')).toBeNull();
  });

  it('knows when its run started from its id', () => {
    expect(runIdStart(NAME)).toBe(Date.parse('2026-11-21T01:00:00Z'));
    expect(runIdStart('lanes.jsonl')).toBeNull();
  });

  it('finds heavy-run\'s folder as heavy-run does', () => {
    expect(heavyRunStateDir({ HEAVY_RUN_STATE: '/s' }, '/home/me')).toBe('/s');
    expect(heavyRunStateDir({ XDG_STATE_HOME: '/x' }, '/home/me')).toBe(path.join('/x', 'heavy-run'));
    expect(heavyRunStateDir({}, '/home/me')).toBe(path.join('/home/me', '.local', 'state', 'heavy-run'));
  });
});

describe('the jobs running now', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'heavy-jobs-'));
    await mkdir(path.join(dir, 'runs'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('a record without its end whose heavy-run is alive; not one ended, killed or too old', async () => {
    const runs = path.join(dir, 'runs');
    await writeFile(path.join(runs, NAME), [START, PLAN, ITEM].join('\n'));
    await writeFile(path.join(runs, '20261121T005000Z-quasar-1-aaaa.jsonl'), [START.replace('47594', '1'), END].join('\n'));
    await writeFile(path.join(runs, '20261121T005500Z-quasar-2-bbbb.jsonl'), START.replace('"pid":47594', '"pid":2'));
    await writeFile(path.join(runs, '20261119T010000Z-quasar-3-cccc.jsonl'), START.replace('"pid":47594', '"pid":3'));
    const read = heavyJobsReader({ dir, now: () => NOW, alive: (pid) => pid !== 2 });
    // The ended one ran 981 s: this one, two hours in, is past it — about now, never below zero.
    expect(await read(12)).toEqual([{ label: 'hestia tap tests', cwd: '/repo-ticket-1/web', startedAt: '2026-11-21T01:00:00.000Z', endsAt: '2026-11-21T03:00:00.000Z', percent: 99, for: { worktree: '/repo-ticket-1' } }]);
    await writeFile(path.join(runs, NAME), [START, PLAN, ITEM, END].join('\n'));
    expect(await read(12)).toEqual([]);
  });

  it('none when heavy-run isn\'t on the host', async () => {
    expect(await heavyJobsReader({ dir: path.join(dir, 'nothing') })(12)).toEqual([]);
    // The queue says it couldn't tell, so "none" isn't taken for "nothing runs".
    expect(await heavyQueueReader({ dir: path.join(dir, 'nothing') })(12)).toEqual({ running: [], waiting: [], stuck: [], unread: true });
  });

  it('a running job says how far it is and about when it ends, from the latest earlier runs of its label in its project', async () => {
    const runs = path.join(dir, 'runs');
    await writeFile(path.join(runs, NAME), [START, PLAN].join('\n'));
    // Two earlier runs: one passed in 4000 s, one failed in 981 s; the passed ones count when there are any.
    await writeFile(path.join(runs, '20261120T010000Z-quasar-5-aaaa.jsonl'), [START.replace('"pid":47594', '"pid":5'), END.replace('"exit":1', '"exit":0').replace('"duration":981.277', '"duration":4000')].join('\n'));
    await writeFile(path.join(runs, '20261120T020000Z-quasar-6-bbbb.jsonl'), [START.replace('"pid":47594', '"pid":6'), END].join('\n'));
    const read = heavyQueueReader({ dir, now: () => Date.parse('2026-11-21T01:20:00Z'), alive: (pid) => pid === 47594 });
    const { running } = await read(12);
    expect(running).toEqual([expect.objectContaining({ label: 'hestia tap tests', percent: 30, endsAt: '2026-11-21T02:06:40.000Z' })]);
  });

  // A real waiting file, as heavy-run's wait_for_place writes it (json.dump of the job's info; host-config 2026-11-22),
  // its folders made generic. Not a documented interface: a newer heavy-run that changes it fails here first.
  const WAITING = '{"pid": 61234, "label": "hestia web: vitest src/features/ledger", "cwd": "/repo-ticket-2/web", "identity": "06cfe0f021a1732f28b4c024", "change": {"worktree": "/repo-ticket-2", "branch": "ticket/72ed2000fbd9-honest-progress", "commit": "4ccb87202", "source": "git", "ticket": "72ed2000fbd9"}, "asked": 1795224600.5, "started": 1795224600.5, "fast": false, "lane": "slow", "run": "20261121T013000Z-quasar-61234-ab12", "events": "/state/heavy-run/runs/20261121T013000Z-quasar-61234-ab12.jsonl"}';

  it('a waiting job: when it asked, whose place it gets and about when it starts', async () => {
    const runs = path.join(dir, 'runs');
    await writeFile(path.join(runs, NAME), START.replace('hestia tap tests', 'hestia full (daily)'));
    await writeFile(path.join(runs, '20261120T010000Z-quasar-5-aaaa.jsonl'), [START.replace('hestia tap tests', 'hestia full (daily)').replace('"pid":47594', '"pid":5'), END.replace('"exit":1', '"exit":0').replace('"duration":981.277', '"duration":14000')].join('\n'));
    await writeFile(path.join(dir, 'waiting-61234.json'), WAITING);
    await writeFile(path.join(dir, 'waiting-9.json'), WAITING.replace('"pid": 61234', '"pid": 9'));
    await writeFile(path.join(dir, 'waiting-10.json'), '{"pid": 10, "cut');
    const read = heavyQueueReader({ dir, now: () => Date.parse('2026-11-21T02:00:00Z'), alive: (pid) => pid !== 9 });
    const { waiting } = await read(12);
    expect(waiting).toEqual([{
      label: 'hestia web: vitest src/features/ledger', cwd: '/repo-ticket-2/web', queuedAt: '2026-11-21T01:30:00.500Z',
      behind: 'hestia full (daily)', startsAt: '2026-11-21T04:53:20.000Z', for: { worktree: '/repo-ticket-2', ticket: '72ed2000fbd9' },
    }]);
    expect(readWaiting('[]')).toBeNull();
    expect(readWaiting('{"pid":1,"cwd":"relative","asked":1}')).toBeNull();
  });
});

// A stuck record (format v1, host-config README 「Stuck records」), modelled on
// 2026-11-22: the screen catalog's heavy-run died, its node child held the
// place for 12 hours and a pull request's checks waited behind it.
const STUCK_RUN = '20261122T013000Z-quasar-6494-5f1c';
const STUCK = JSON.stringify({
  v: 1, kind: 'stuck', run: STUCK_RUN, slot: 1, label: 'hestia screen catalog', cwd: '/Users/jen-mbpr/work/2026/tessera-hestia/web', lane: 'slow',
  change: { worktree: '/Users/jen-mbpr/work/2026/tessera-hestia', branch: 'main', commit: '1878dda19', source: 'git' },
  reason: 'holder-gone', detected: 1795354200, started: 1795311000, last_activity: 1795311600, usual: 540, threshold: 5400,
  registered_pid: 6494, registered_alive: false, holders: [6885],
  processes: [
    { pid: 6990, ppid: 6885, elapsed: '12:45:10', command: '/Users/jen-mbpr/Library/Caches/ms-playwright/chromium_headless_shell-1200/chrome-mac/headless_shell --headless' },
    { pid: 6885, ppid: 1, elapsed: '12:45:30', command: `node scripts/screen-catalog/generate.mjs /Users/jen-mbpr/work/2026/tessera-hestia/web/node_modules/playwright/index.mjs ${'x'.repeat(300)}` },
  ],
  looks: { 6885: { open: ['node 6885 jen 9w REG /Users/jen-mbpr/.local/state/heavy-run/slots/slow-1.lock'], where: ['Call graph: 2.0s', '  uv_run', '    kevent'] } },
  events_tail: [{ v: 1, kind: 'item-start', item: 'ledger panel (WebKit)' }, 'heavy-run: interrupted'],
  waiting: [
    { label: 'Maderaojen/tessera-hestia-dev checks 2/2', cwd: '/private/var/fleet/fleetrun1/runner/_work/tessera-hestia-dev/tessera-hestia-dev', lane: 'slow', asked: 1795347000, change: { worktree: '/private/var/fleet/fleetrun1/runner/_work/tessera-hestia-dev/tessera-hestia-dev' } },
    { label: 'Maderaojen/tessera-hestia-dev checks 2/2', cwd: '/private/var/fleet/fleetrun2/runner/_work/tessera-hestia-dev/tessera-hestia-dev', lane: 'slow', asked: 1795347200, change: null },
  ],
  resolved: null, resolved_by: null,
});

describe('a stuck record', () => {
  it('reads as Hestia\'s own: times, why, the real holder first, commands cut, who waits behind, where the evidence is', () => {
    const job = readStuck(STUCK, `/state/stuck/${STUCK_RUN}.json`);
    expect(job).toMatchObject({
      run: STUCK_RUN, label: 'hestia screen catalog', cwd: '/Users/jen-mbpr/work/2026/tessera-hestia/web', reason: 'holder-gone',
      startedAt: '2026-11-22T01:30:00.000Z', detectedAt: '2026-11-22T13:30:00.000Z', lastActivityAt: '2026-11-22T01:40:00.000Z',
      usualSeconds: 540, thresholdSeconds: 5400, registeredPid: 6494, registeredAlive: false, holders: [6885],
      waitingBehind: ['Maderaojen/tessera-hestia-dev checks 2/2'], for: { worktree: '/Users/jen-mbpr/work/2026/tessera-hestia' },
      evidence: `/state/stuck/${STUCK_RUN}.json`,
    });
    expect(job!.resolvedAt).toBeUndefined();
    expect(job!.processes.map((one) => one.pid)).toEqual([6885, 6990]);
    expect(job!.processes[0]!.command.length).toBeLessThanOrEqual(200);
    expect(job!.processes[0]!.command.startsWith('node scripts/screen-catalog/generate.mjs')).toBe(true);
    // What only the file needs (lsof, sample) isn't carried.
    expect(JSON.stringify(job)).not.toContain('kevent');
  });

  it('left-behind (tessera-fleet PR #197): the job ended, what it started still holds the place; when it ended', () => {
    const left = readStuck(STUCK.replace('"holder-gone"', '"left-behind"').replace('"usual":540', '"ended":1795312000,"stopped":[],"usual":540'), '/f');
    expect(left).toMatchObject({ reason: 'left-behind', endedAt: '2026-11-22T01:46:40.000Z', holders: [6885] });
    // Older records have no `ended`.
    expect(readStuck(STUCK, '/f')!.endedAt).toBeUndefined();
  });

  it('resolved: when and how; another version, kind or reason, or a file cut short, doesn\'t read', () => {
    const resolved = readStuck(STUCK.replace('"resolved":null,"resolved_by":null', '"resolved":1795356000,"resolved_by":"ended"'), '/f');
    expect(resolved).toMatchObject({ resolvedAt: '2026-11-22T14:00:00.000Z', resolvedBy: 'ended' });
    expect(readStuck(STUCK.replace('"v":1', '"v":2'), '/f')).toBeNull();
    expect(readStuck(STUCK.replace('"kind":"stuck"', '"kind":"run"'), '/f')).toBeNull();
    expect(readStuck(STUCK.replace('"holder-gone"', '"other"'), '/f')).toBeNull();
    expect(readStuck(STUCK.slice(0, 100), '/f')).toBeNull();
    expect(readStuck('[]', '/f')).toBeNull();
  });

  it('the queue lists the open ones and those resolved within its window; a file that doesn\'t read is skipped', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'heavy-stuck-'));
    try {
      await mkdir(path.join(dir, 'runs'));
      await mkdir(path.join(dir, 'stuck'));
      const stuck = path.join(dir, 'stuck');
      await writeFile(path.join(stuck, `${STUCK_RUN}.json`), STUCK);
      await writeFile(path.join(stuck, 'old.json'), STUCK.replace(STUCK_RUN, 'old').replace('"resolved":null', '"resolved":1795000000'));
      await writeFile(path.join(stuck, 'recent.json'), STUCK.replace(STUCK_RUN, 'recent').replace('"resolved":null', '"resolved":1795356000'));
      await writeFile(path.join(stuck, 'cut.json'), '{"v":1,"kind":"st');
      const read = heavyQueueReader({ dir, now: () => Date.parse('2026-11-22T15:00:00Z'), alive: () => false });
      const { stuck: found, running } = await read(12);
      expect(found.map((one) => [one.run, one.resolvedAt ?? null])).toEqual([[STUCK_RUN, null], ['recent', '2026-11-22T14:00:00.000Z']]);
      expect(found[0]!.evidence).toBe(path.join(stuck, `${STUCK_RUN}.json`));
      expect(running).toEqual([]);
      // No stuck folder (a heavy-run before stuck records): none.
      await rm(stuck, { recursive: true });
      expect((await read(12)).stuck).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("heavy-run's estimate", () => {
  const run = (name: string, duration: number, exit = 0, label = 'full') => ({ name, label, cwd: '/r', project: '/r', exit, duration });

  it('the median of the latest five, the passed ones when there are any; none without a project or earlier runs', () => {
    const runs = [run('1', 10), run('2', 20), run('3', 30), run('4', 1000, 1), run('5', 40), run('6', 50), run('7', 60)];
    expect(usualSeconds(runs, '/r', 'full')).toBe(45);
    expect(usualSeconds([run('1', 900, 1)], '/r', 'full')).toBe(900);
    expect(usualSeconds(runs, undefined, 'full')).toBeNull();
    expect(usualSeconds(runs, '/r', 'other')).toBeNull();
  });

  it('a waiter gets the first place to free up, the next one after it; unknown before it leaves its start unknown', () => {
    const now = 0;
    expect(waitingStarts([{ lane: 'slow', endsAt: 100_000, label: 'full' }], [{ lane: 'slow', label: 'a', usual: 50 }, { lane: 'slow', label: 'b', usual: 10 }], now))
      .toEqual([{ startsAt: 100_000, behind: 'full' }, { startsAt: 150_000, behind: 'a' }]);
    expect(waitingStarts([{ lane: 'slow', endsAt: null, label: 'full' }], [{ lane: 'slow', label: 'a', usual: 50 }], now)).toEqual([{ startsAt: null, behind: 'full' }]);
    expect(waitingStarts([], [{ lane: 'fast', label: 'a', usual: null }, { lane: 'fast', label: 'b', usual: 5 }], now)).toEqual([{ startsAt: 0, behind: null }, { startsAt: null, behind: 'a' }]);
  });
});
