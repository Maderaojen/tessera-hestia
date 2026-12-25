import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  __resetAccountStatusForTests, getAccountStatus, msUntilNextQuarter, refreshAfterLogin, requestRefresh, startAccountStatusSchedule, sweep,
  type SweepDeps,
} from '../../src/account-status/index.js';
import { mergeAccount, readSnapshot, writeSnapshot, type Snapshot } from '../../src/account-status/snapshot.js';
import { baseStatus, usageWindow, type AccountRef, type AccountStatus } from '../../src/account-readers/types.js';

const ref = (name: string): AccountRef => ({
  id: `janus:claude:${name}`, provider: 'claude', name, source: 'janus', home: `/h/${name}`, launch: ['janus', 'run', name], env: {}, unsetEnv: [],
});
const ok = (name: string, used: number, at: string): AccountStatus => ({
  ...baseStatus(ref(name), new Date(at)), state: 'ok', windows: [usageWindow('five_hour', '5 小時', used, 300, null)],
});
const failed = (name: string, at: string): AccountStatus => ({ ...baseStatus(ref(name), new Date(at)), state: 'error', error: 'timed out', problem: { code: 'timed_out', cliVersion: '2.1.358' } });

// In-memory snapshot "file" plus a scripted prober.
function fakeDeps(start: string, probeResult: (a: AccountRef) => AccountStatus, initial: Snapshot | null = null) {
  let stored = initial;
  let clock = new Date(start);
  const probe = vi.fn(async (a: AccountRef) => probeResult(a));
  const deps: SweepDeps = {
    list: async () => ({ accounts: [ref('claude-home'), ref('claude-work')], janusAvailable: true }),
    probe,
    read: async () => stored,
    write: async (s) => { stored = s; },
    now: () => clock,
  };
  return { deps, probe, stored: () => stored, setNow: (iso: string) => { clock = new Date(iso); } };
}

afterEach(() => { __resetAccountStatusForTests(); vi.useRealTimers(); });

describe('mergeAccount', () => {
  it('records the success time of a good reading', () => {
    expect(mergeAccount(ok('a', 10, '2026-09-24T07:00:00Z'), undefined)).toMatchObject({ lastSuccessAt: '2026-09-24T07:00:00.000Z', stale: false });
  });

  it('keeps the last good numbers, flagged stale, when a probe fails transiently', () => {
    const previous = mergeAccount(ok('a', 42, '2026-09-24T07:00:00Z'), undefined);
    const merged = mergeAccount(failed('a', '2026-09-24T07:15:00Z'), previous);
    expect(merged).toMatchObject({ state: 'ok', stale: true, error: 'timed out', problem: { code: 'timed_out', cliVersion: '2.1.358' }, lastSuccessAt: '2026-09-24T07:00:00.000Z' });
    expect(merged.windows[0].usedPercent).toBe(42);
  });

  it('gives each window of a good reading its time and source', () => {
    const merged = mergeAccount({ ...ok('a', 10, '2026-09-24T07:00:00Z'), method: 'claude-cli-usage' }, undefined);
    expect(merged.windows[0]).toMatchObject({ observedAt: '2026-09-24T07:00:00.000Z', source: 'claude-cli-usage' });
  });

  it('keeps the old windows\' own time when a probe fails, not the failure\'s', () => {
    const previous = mergeAccount({ ...ok('a', 42, '2026-09-24T07:00:00Z'), method: 'claude-cli-usage' }, undefined);
    const merged = mergeAccount(failed('a', '2026-09-24T09:15:00Z'), previous);
    expect(merged.fetchedAt).toBe('2026-09-24T09:15:00.000Z');
    expect(merged.windows[0]).toMatchObject({ usedPercent: 42, observedAt: '2026-09-24T07:00:00.000Z' });
  });

  it('logs a failed read with a fixed code, for telling a busy host apart later', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { deps } = fakeDeps('2026-09-24T07:00:00Z', (a) => failed(a.name, '2026-09-24T07:00:00Z'));
    await sweep('schedule', deps);
    expect(warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('quota.read-failed') && line.includes('problem=timed_out cli=2.1.358'))).toHaveLength(2);
    expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).not.toContain('claude-home');
    warn.mockRestore();
  });

  it('lets a definitive answer (logged out) replace old numbers', () => {
    const previous = mergeAccount(ok('a', 42, '2026-09-24T07:00:00Z'), undefined);
    const merged = mergeAccount({ ...failed('a', '2026-09-24T07:15:00Z'), state: 'unauthenticated' }, previous);
    expect(merged).toMatchObject({ state: 'unauthenticated', stale: false, windows: [], lastSuccessAt: '2026-09-24T07:00:00.000Z' });
  });
});

describe('the report', () => {
  it('marks a window past its reset as reset, with no share carried over, and gives an older window its account\'s time', async () => {
    const legacy = { ...ok('claude-home', 80, '2026-09-24T07:00:00Z'), lastSuccessAt: '2026-09-24T07:00:00.000Z', windows: [usageWindow('five_hour', '5 小時', 80, 300, '2026-09-24T08:00:00.000Z'), usageWindow('seven_day', '7 天', 30, 10080, '2026-09-30T00:00:00.000Z')] };
    const snapshot: Snapshot = { version: 1, sweptAt: '2026-09-24T07:00:00.000Z', trigger: 'schedule', janusAvailable: true, accounts: [legacy] };
    const { deps, setNow } = fakeDeps('2026-09-24T07:30:00Z', (a) => ok(a.name, 1, '2026-09-24T07:30:00Z'), snapshot);
    setNow('2026-09-24T08:30:00Z');
    const [shown] = (await getAccountStatus(deps)).accounts;
    expect(shown!.windows[0]).toMatchObject({ id: 'five_hour', resetPassed: true, usedPercent: 0, remainingPercent: 100 });
    expect(shown!.windows[1]).toMatchObject({ id: 'seven_day', usedPercent: 30, observedAt: '2026-09-24T07:00:00.000Z' });
    expect(shown!.windows[1]).not.toHaveProperty('resetPassed');
  });
});

describe('snapshot file', () => {
  it('round-trips atomically and rejects foreign content', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'snapshot-'));
    const file = path.join(dir, 'account-status.json');
    expect(await readSnapshot(file)).toBeNull();
    const snapshot: Snapshot = { version: 1, sweptAt: '2026-09-24T07:00:00.000Z', trigger: 'schedule', janusAvailable: true, accounts: [] };
    await writeSnapshot(snapshot, file);
    expect(await readSnapshot(file)).toEqual(snapshot);
    expect(await readdir(dir)).toEqual(['account-status.json']); // no tmp left behind
    expect(JSON.parse(await readFile(file, 'utf8')).trigger).toBe('schedule');
  });
});

describe('sweep', () => {
  it('probes every account sequentially and writes one snapshot', async () => {
    let inFlight = 0;
    const f = fakeDeps('2026-09-24T07:15:00Z', (a) => ok(a.name, 5, '2026-09-24T07:15:00Z'));
    f.probe.mockImplementation(async (a) => {
      inFlight++;
      expect(inFlight).toBe(1);
      await new Promise((r) => setImmediate(r)); // lets a second probe start, if the sweep ran them at once
      inFlight--;
      return ok(a.name, 5, '2026-09-24T07:15:00Z');
    });
    const snapshot = await sweep('schedule', f.deps);
    expect(snapshot).toMatchObject({ trigger: 'schedule', sweptAt: '2026-09-24T07:15:00.000Z', janusAvailable: true });
    expect(f.stored()?.accounts.map((a) => a.name)).toEqual(['claude-home', 'claude-work']);
  });

  it('records whether every account source answered, and reads an older snapshot as whole', async () => {
    const f = fakeDeps('2026-09-24T07:15:00Z', (a) => ok(a.name, 5, '2026-09-24T07:15:00Z'));
    f.deps.list = async () => ({ accounts: [ref('claude-home')], janusAvailable: false, sourcesComplete: false });
    await sweep('schedule', f.deps);
    expect(await getAccountStatus(f.deps)).toMatchObject({ janusAvailable: false, sourcesComplete: false });
    const older = fakeDeps('2026-09-24T07:15:00Z', () => { throw new Error('unused'); }, { version: 1, sweptAt: '2026-09-24T07:00:00.000Z', trigger: 'schedule', janusAvailable: false, accounts: [] });
    expect(await getAccountStatus(older.deps)).toMatchObject({ janusAvailable: false, sourcesComplete: true });
  });

  it('shares one in-flight sweep between concurrent callers', async () => {
    const f = fakeDeps('2026-09-24T07:15:00Z', (a) => ok(a.name, 5, '2026-09-24T07:15:00Z'));
    const [a, b] = await Promise.all([sweep('schedule', f.deps), sweep('manual', f.deps)]);
    expect(a).toBe(b);
    expect(f.probe).toHaveBeenCalledTimes(2); // two accounts, one sweep
  });
});

describe('reading and refreshing', () => {
  const fresh: Snapshot = {
    version: 1, sweptAt: '2026-09-24T07:15:00.000Z', trigger: 'schedule', janusAvailable: true,
    accounts: [mergeAccount(ok('claude-home', 5, '2026-09-24T07:15:00Z'), undefined)],
  };

  it('GET only reads the file', async () => {
    const f = fakeDeps('2026-09-24T07:16:00Z', () => { throw new Error('must not probe'); }, fresh);
    expect(await getAccountStatus(f.deps)).toMatchObject({ fetchedAt: fresh.sweptAt, trigger: 'schedule', sweeping: false });
    expect(f.probe).not.toHaveBeenCalled();
  });

  it('a sidebar view re-probes only data older than 5 minutes', async () => {
    const f = fakeDeps('2026-09-24T07:19:59Z', (a) => ok(a.name, 9, '2026-09-24T07:20:00Z'), fresh);
    expect((await requestRefresh(false, f.deps)).sweeping).toBe(false);
    f.setNow('2026-09-24T07:20:01Z');
    const report = await requestRefresh(false, f.deps);
    expect(report).toMatchObject({ sweeping: true, fetchedAt: fresh.sweptAt }); // answers with the old file right away
    await vi.waitFor(() => expect(f.stored()?.trigger).toBe('view'));
  });

  it('a manual refresh always re-probes', async () => {
    const f = fakeDeps('2026-09-24T07:15:30Z', (a) => ok(a.name, 9, '2026-09-24T07:15:30Z'), fresh);
    expect((await requestRefresh(true, f.deps)).sweeping).toBe(true);
    await vi.waitFor(() => expect(f.stored()?.trigger).toBe('manual'));
  });
});

describe('after a login (refreshAfterLogin)', () => {
  // Probes that answer when the test says, in the order they were asked.
  function controlled(start: string, initial: Snapshot) {
    const f = fakeDeps(start, () => { throw new Error('unused'); }, initial);
    const calls: { name: string; answer: (status: AccountStatus | Error) => void }[] = [];
    f.probe.mockImplementation((a: AccountRef) => new Promise<AccountStatus>((resolve, reject) => {
      calls.push({ name: a.name, answer: (status) => (status instanceof Error ? reject(status) : resolve(status)) });
    }));
    const call = async (index: number) => { await vi.waitFor(() => expect(calls.length).toBeGreaterThan(index)); return calls[index]!; };
    return { ...f, call };
  }
  const WORK = 'janus:claude:claude-work';
  const before: Snapshot = {
    version: 1, sweptAt: '2026-09-24T07:00:00.000Z', trigger: 'schedule', janusAvailable: true,
    accounts: [mergeAccount(ok('claude-home', 5, '2026-09-24T07:00:00Z'), undefined), { ...failed('claude-work', '2026-09-24T07:00:00Z'), state: 'unauthenticated', lastSuccessAt: null, stale: false }],
  };

  it('checks that account on its own first, leaving the others, then sweeps', async () => {
    const f = controlled('2026-09-24T07:15:00Z', before);
    const done = refreshAfterLogin(WORK, f.deps);
    expect(await getAccountStatus(f.deps)).toMatchObject({ checking: [WORK], sweeping: true });
    const first = await f.call(0);
    expect(first.name).toBe('claude-work');
    first.answer(ok('claude-work', 7, '2026-09-24T07:15:01Z'));
    await vi.waitFor(() => expect(f.stored()?.accounts.find((a) => a.id === WORK)?.state).toBe('ok'));
    expect(f.stored()?.accounts.find((a) => a.name === 'claude-home')).toEqual(before.accounts[0]);
    expect(f.stored()?.sweptAt).toBe(before.sweptAt);
    expect(await getAccountStatus(f.deps)).toMatchObject({ checking: [], sweeping: true });
    // Then the whole sweep.
    (await f.call(1)).answer(ok('claude-home', 6, '2026-09-24T07:15:02Z'));
    (await f.call(2)).answer(ok('claude-work', 8, '2026-09-24T07:15:03Z'));
    const final = await done;
    expect(final.trigger).toBe('manual');
    expect(await getAccountStatus(f.deps)).toMatchObject({ checking: [], sweeping: false });
  });

  it("keeps the new reading when a sweep that read the account before the login finishes after it", async () => {
    const f = controlled('2026-09-24T07:15:00Z', before);
    const earlier = sweep('schedule', f.deps);
    (await f.call(0)).answer(ok('claude-home', 5, '2026-09-24T07:15:00Z'));
    const stale = await f.call(1); // the sweep's probe of claude-work, from before the login
    const done = refreshAfterLogin(WORK, f.deps);
    const own = await f.call(2);
    expect(own.name).toBe('claude-work');
    own.answer(ok('claude-work', 7, '2026-09-24T07:15:30Z'));
    await vi.waitFor(() => expect(f.stored()?.accounts.find((a) => a.id === WORK)?.state).toBe('ok'));
    stale.answer({ ...failed('claude-work', '2026-09-24T07:15:10Z'), state: 'unauthenticated' });
    await earlier;
    expect(f.stored()?.trigger).toBe('schedule');
    expect(f.stored()?.accounts.find((a) => a.id === WORK)).toMatchObject({ state: 'ok', fetchedAt: '2026-09-24T07:15:30.000Z' });
    // Between that sweep and the next one, still sweeping.
    expect((await getAccountStatus(f.deps)).sweeping).toBe(true);
    (await f.call(3)).answer(ok('claude-home', 6, '2026-09-24T07:16:00Z'));
    (await f.call(4)).answer(ok('claude-work', 8, '2026-09-24T07:16:01Z'));
    await done;
    expect((await getAccountStatus(f.deps)).sweeping).toBe(false);
  });

  it('stops checking the account when its probe fails, and still sweeps', async () => {
    const f = controlled('2026-09-24T07:15:00Z', before);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const done = refreshAfterLogin(WORK, f.deps);
    (await f.call(0)).answer(new Error('cli crashed'));
    await vi.waitFor(async () => expect((await getAccountStatus(f.deps)).checking).toEqual([]));
    expect(f.stored()).toEqual(before);
    (await f.call(1)).answer(ok('claude-home', 6, '2026-09-24T07:15:02Z'));
    (await f.call(2)).answer(ok('claude-work', 8, '2026-09-24T07:15:03Z'));
    await done;
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("adds an account the snapshot doesn't have yet (one just created)", async () => {
    const f = controlled('2026-09-24T07:15:00Z', { ...before, accounts: [before.accounts[0]!] });
    const done = refreshAfterLogin(WORK, f.deps);
    (await f.call(0)).answer(ok('claude-work', 7, '2026-09-24T07:15:01Z'));
    await vi.waitFor(() => expect(f.stored()?.accounts.map((a) => a.id)).toEqual(['janus:claude:claude-home', WORK]));
    (await f.call(1)).answer(ok('claude-home', 6, '2026-09-24T07:15:02Z'));
    (await f.call(2)).answer(ok('claude-work', 8, '2026-09-24T07:15:03Z'));
    await done;
  });
});

describe('schedule', () => {
  it('fires on the next :00 / :15 / :30 / :45', () => {
    expect(msUntilNextQuarter(new Date('2026-09-24T07:14:59.000Z'))).toBe(1_000);
    expect(msUntilNextQuarter(new Date('2026-09-24T07:15:00.000Z'))).toBe(15 * 60_000);
    expect(msUntilNextQuarter(new Date('2026-09-24T07:52:30.000Z'))).toBe(7.5 * 60_000);
  });

  it('sweeps at startup only when the file is older than 15 minutes, then on every quarter hour', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T07:10:00Z'));
    const f = fakeDeps('2026-09-24T07:10:00Z', (a) => ok(a.name, 1, new Date().toISOString()), {
      version: 1, sweptAt: '2026-09-24T07:00:00.000Z', trigger: 'schedule', janusAvailable: true, accounts: [],
    });
    f.deps.now = () => new Date();
    await startAccountStatusSchedule(f.deps);
    expect(f.probe).not.toHaveBeenCalled(); // 10 min old: fresh enough
    await vi.advanceTimersByTimeAsync(5 * 60_000); // → 07:15
    expect(f.stored()?.trigger).toBe('schedule');
    expect(f.stored()?.sweptAt).toBe('2026-09-24T07:15:00.000Z');
    await vi.advanceTimersByTimeAsync(15 * 60_000); // → 07:30
    expect(f.stored()?.sweptAt).toBe('2026-09-24T07:30:00.000Z');
  });

  it('sweeps immediately at startup when there is no file yet', async () => {
    vi.useFakeTimers();
    const f = fakeDeps('2026-09-24T07:10:00Z', (a) => ok(a.name, 1, '2026-09-24T07:10:00Z'));
    await startAccountStatusSchedule(f.deps);
    await vi.waitFor(() => expect(f.stored()?.trigger).toBe('startup'));
  });
});
