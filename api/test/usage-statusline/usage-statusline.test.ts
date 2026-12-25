import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAccountStatusForTests, addUsageSource, getAccountStatus, sweep, type SweepDeps } from '../../src/account-status/index.js';
import type { Snapshot } from '../../src/account-status/snapshot.js';
import { baseStatus, usageWindow, type AccountRef, type AccountStatus } from '../../src/account-readers/types.js';
import { ownStatusLine } from '../../src/usage-statusline/claude-statusline.js';
import { claudeStatuslineSettings, claudeStatuslineSource, FRESH_MS, PROBE_AT_LEAST_EVERY_MS } from '../../src/usage-statusline/index.js';
import { configDirOf, lastReplyAt, lastReplyAtIn, markProbed, readRecord, recordFile, recordOf, writeRecord } from '../../src/usage-statusline/record.js';

// Claude Code 2.1.330's status line input, captured 2026-11-22 (paths and ids
// replaced): before the session's first reply it has no rate_limits, after it
// five_hour 45% and seven_day 67%.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'usage-statusline');
const fixture = (name: string) => JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as Record<string, unknown>;
const AFTER = fixture('statusline-2.1.330.json');
const BEFORE = fixture('statusline-2.1.330-before-reply.json');
const limits = AFTER.rate_limits as { five_hour: { resets_at: number }; seven_day: { resets_at: number } };
// A moment both of the sample's windows are still running.
const NOW = new Date(Math.min(limits.five_hour.resets_at, limits.seven_day.resets_at) * 1000 - 60 * 60_000);

let dir = '';
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-statusline-')); });
afterEach(async () => { __resetAccountStatusForTests(); await rm(dir, { recursive: true, force: true }); });

const account = (home: string): AccountRef => ({ id: 'native:claude:default', provider: 'claude', name: 'default', source: 'native', home, launch: ['claude'], env: {}, unsetEnv: [] });

describe('the record of Claude Code\'s status line input', () => {
  it('keeps the five-hour and weekly numbers of a sample after a reply; nothing before one', () => {
    const record = recordOf(AFTER, '/h/.claude', NOW)!;
    expect(record).toMatchObject({ configDir: '/h/.claude', version: '2.1.330', fiveHour: { usedPercent: 45 }, sevenDay: { usedPercent: 67 } });
    expect(record.fiveHour!.resetsAt).toBe(new Date(limits.five_hour.resets_at * 1000).toISOString());
    expect(recordOf(BEFORE, '/h/.claude', NOW)).toBeNull();
    expect(recordOf({ rate_limits: { five_hour: { used_percentage: 'x' } } }, '/h/.claude', NOW)).toBeNull();
  });

  it('is written whole and read back only for its own account; no path in its name', async () => {
    await writeRecord(dir, recordOf(AFTER, '/h/a', NOW)!);
    expect((await readRecord(dir, '/h/a'))?.fiveHour?.usedPercent).toBe(45);
    expect(await readRecord(dir, '/h/b')).toBeNull();
    expect(path.basename(recordFile(dir, '/h/a'))).toMatch(/^[0-9a-f]{24}\.json$/);
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  // quasar 2026-12-11: sessions of ~/.claude idle since Dec 8–11 (2.1.337, last
  // reply 2026-12-10T13:13Z…) still ran their status line today and wrote the
  // week they last saw (45%, 87%) over the working one's; /usage said 99%.
  it('is as old as the session\'s last reply (when the numbers came), not when the status line ran', () => {
    const lines = [
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-10T13:13:57.047Z', message: { model: 'claude-opus-5-5', content: [] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-10T13:14:00.000Z', message: { content: 'thanks' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-11T05:36:11.860Z', message: { model: '<synthetic>', content: [] } }),
      JSON.stringify({ type: 'artifact-autoreact-ledger' }),
      '{"type":"assistant", broken',
    ].join('\n');
    expect(lastReplyAtIn(lines)?.toISOString()).toBe('2026-12-10T13:13:57.047Z');
    expect(lastReplyAtIn(JSON.stringify({ type: 'user', timestamp: '2026-12-10T13:14:00.000Z' }))).toBeNull();
  });

  it('reads the last reply from the transcript\'s end; none without a transcript', async () => {
    const transcript = path.join(dir, 'session.jsonl');
    const filler = JSON.stringify({ type: 'user', timestamp: '2026-12-11T00:00:00.000Z', message: { content: 'x'.repeat(1000) } });
    await writeFile(transcript, [JSON.stringify({ type: 'assistant', timestamp: '2026-12-09T00:00:00.000Z', message: { model: 'm' } }), ...Array(400).fill(filler), JSON.stringify({ type: 'assistant', timestamp: '2026-12-11T11:29:46.217Z', message: { model: 'm' } })].join('\n'));
    expect((await lastReplyAt(transcript))?.toISOString()).toBe('2026-12-11T11:29:46.217Z');
    expect(await lastReplyAt(path.join(dir, 'none.jsonl'))).toBeNull();
    expect(await lastReplyAt(undefined)).toBeNull();
  });

  it('never replaces a record read later by one read earlier (an idle session\'s old numbers)', async () => {
    const working = recordOf(AFTER, '/h/a', new Date('2026-12-11T11:29:46.217Z'))!;
    const idle = recordOf({ ...AFTER, rate_limits: { seven_day: { used_percentage: 45, resets_at: limits.seven_day.resets_at } } }, '/h/a', new Date('2026-12-10T13:13:57.047Z'))!;
    await writeRecord(dir, working);
    await writeRecord(dir, idle);
    expect((await readRecord(dir, '/h/a'))?.sevenDay?.usedPercent).toBe(67);
    const later = recordOf(AFTER, '/h/a', new Date('2026-12-11T11:40:00.000Z'))!;
    await writeRecord(dir, { ...later, sevenDay: { ...later.sevenDay!, usedPercent: 70 } });
    expect((await readRecord(dir, '/h/a'))?.sevenDay?.usedPercent).toBe(70);
  });

  it('belongs to CLAUDE_CONFIG_DIR, else ~/.claude', () => {
    expect(configDirOf({ CLAUDE_CONFIG_DIR: '/p/claude-work' }, '/h')).toBe('/p/claude-work');
    expect(configDirOf({}, '/h')).toBe('/h/.claude');
  });
});

describe('the person\'s own status line', () => {
  const settings: Record<string, string> = {
    '/w/p/.claude/settings.local.json': 'echo local',
    '/w/p/.claude/settings.json': 'echo project',
    '/h/.claude/settings.json': 'bash ~/.claude/statusline-command.sh',
  };
  it('is the project\'s local one, then the project\'s, then the account\'s', () => {
    expect(ownStatusLine(AFTER, '/h/.claude', (file) => settings[file] ?? null)).toBe('echo local');
    expect(ownStatusLine(AFTER, '/h/.claude', (file) => (file.endsWith('settings.local.json') ? null : settings[file] ?? null))).toBe('echo project');
    expect(ownStatusLine(AFTER, '/h/.claude', (file) => (file.startsWith('/h') ? settings[file]! : null))).toBe('bash ~/.claude/statusline-command.sh');
    expect(ownStatusLine(AFTER, '/h/.claude', () => null)).toBeNull();
  });
  it('is never Hestia\'s own', () => {
    expect(ownStatusLine(AFTER, '/h/.claude', () => '\'/n/node\' \'/a/dist/src/usage-statusline/claude-statusline.js\' \'/s\'')).toBeNull();
  });

  it('runs with the same input and prints what it prints, the numbers kept (the process itself)', async () => {
    const project = path.join(dir, 'project');
    const configDir = path.join(dir, 'config');
    await mkdir(path.join(project, '.claude'), { recursive: true });
    await mkdir(configDir, { recursive: true });
    await writeFile(path.join(project, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'printf "own:%s" "$(cat | head -c 1)"' } }));
    const transcript = path.join(dir, 'session.jsonl');
    await writeFile(transcript, `${JSON.stringify({ type: 'assistant', timestamp: '2026-11-22T10:00:00.000Z', message: { model: 'm' } })}\n`);
    const input = JSON.stringify({ ...AFTER, cwd: project, workspace: { current_dir: project, project_dir: project }, transcript_path: transcript });
    const tsx = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules', '.bin', 'tsx');
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'usage-statusline', 'claude-statusline.ts');
    const records = path.join(dir, 'records');
    const out = spawnSync(tsx, [script, records], { input, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: configDir }, timeout: 30_000 });
    expect(out.status).toBe(0);
    expect(out.stdout).toBe('own:{');
    expect(await readRecord(records, configDir)).toMatchObject({ at: '2026-11-22T10:00:00.000Z', sevenDay: { usedPercent: 67 } });
    // A session whose last reply can't be told keeps nothing.
    const other = path.join(dir, 'other-config');
    await mkdir(other, { recursive: true });
    spawnSync(tsx, [script, records], { input: JSON.stringify({ ...AFTER, transcript_path: path.join(dir, 'gone.jsonl') }), encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: other }, timeout: 30_000 });
    expect(await readRecord(records, other)).toBeNull();
  });
});

describe('the launch settings', () => {
  it('are only there when the status line process is built, its paths quoted', () => {
    expect(claudeStatuslineSettings('/s', '/nowhere/claude-statusline.js')).toBeNull();
    const file = fileURLToPath(import.meta.url);
    expect(claudeStatuslineSettings('/s/it\'s', file, '/n/node')).toEqual({ statusLine: { type: 'command', command: `'/n/node' '${file}' '/s/it'\\''s'` } });
  });
});

describe('the usage source', () => {
  const at = (ms: number) => new Date(NOW.getTime() + ms);
  const fable = usageWindow('seven_day_fable', '本週 Fable', 21, 10080, new Date(NOW.getTime() + 24 * 60 * 60_000).toISOString());
  const previous: AccountStatus = { ...baseStatus(account('/h/.claude'), at(-30 * 60_000)), state: 'ok', method: 'claude-cli-usage', windows: [usageWindow('five_hour', '5 小時', 40, 300, null), fable] };
  const identity = vi.fn(async () => ({ email: 'me@example.com', plan: 'max' }));

  it('stands in for /usage while the status line is fresh and /usage answered within the hour, keeping its per-model weeks', async () => {
    await writeRecord(dir, recordOf(AFTER, '/h/.claude', at(-5 * 60_000))!);
    await markProbed(dir, '/h/.claude', at(-30 * 60_000));
    const status = (await claudeStatuslineSource(dir, identity).instead(account('/h/.claude'), previous, NOW))!;
    expect(status).toMatchObject({ state: 'ok', method: 'claude-statusline', identity: { email: 'me@example.com' }, fetchedAt: at(-5 * 60_000).toISOString() });
    expect(status.windows.map((w) => [w.id, w.usedPercent])).toEqual([['five_hour', 45], ['seven_day_fable', 21], ['seven_day', 67]]);
  });

  it('keeps a per-model week whose reset /usage didn\'t give (its text unread), and one already reset (a report marks it reset)', async () => {
    // quasar 2026-11-22 21:45: /usage's `seven_day_fable` came with resetsAt null and was lost.
    const unread = usageWindow('seven_day_fable', '本週 Fable', 64, 10080, null);
    const reset = usageWindow('seven_day_other', '本週 Other', 9, 10080, at(-60_000).toISOString());
    await writeRecord(dir, recordOf(AFTER, '/h/.claude', at(-5 * 60_000))!);
    await markProbed(dir, '/h/.claude', at(-10 * 60_000));
    const status = (await claudeStatuslineSource(dir, identity).instead(account('/h/.claude'), { ...previous, windows: [unread, reset] }, NOW))!;
    expect(status.windows.map((w) => w.id)).toEqual(['seven_day_fable', 'seven_day_other', 'five_hour', 'seven_day']);
  });

  it('carries a window the status line didn\'t give with its own time, not the status line\'s', async () => {
    // quasar 2026-12-11: the status line had seven_day only; /usage's five hours passed for new.
    const weekOnly = { ...AFTER, rate_limits: { seven_day: (AFTER.rate_limits as Record<string, unknown>).seven_day } };
    await writeRecord(dir, recordOf(weekOnly, '/h/.claude', at(-60_000))!);
    await markProbed(dir, '/h/.claude', at(-30 * 60_000));
    const withTimes = { ...previous, lastSuccessAt: at(-30 * 60_000).toISOString(), windows: [usageWindow('five_hour', '5 小時', 40, 300, null), usageWindow('seven_day', '7 天', 65, 10080, null)] };
    const status = (await claudeStatuslineSource(dir, identity).instead(account('/h/.claude'), withTimes, NOW))!;
    expect(status.windows.map((w) => [w.id, w.usedPercent, w.observedAt, w.source])).toEqual([
      ['five_hour', 40, at(-30 * 60_000).toISOString(), 'claude-cli-usage'],
      ['seven_day', 67, at(-60_000).toISOString(), 'claude-statusline'],
    ]);
  });

  it('asks /usage itself when the status line disagrees with it on the same window', async () => {
    // quasar 2026-12-11: the same week, 87% on the status line, 99% from /usage.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await writeRecord(dir, recordOf(AFTER, '/h/.claude', at(-60_000))!);
    await markProbed(dir, '/h/.claude', at(-30 * 60_000));
    const sevenDayReset = new Date(limits.seven_day.resets_at * 1000).toISOString();
    const disagreeing = { ...previous, lastSuccessAt: at(-30 * 60_000).toISOString(), windows: [usageWindow('seven_day', '7 天', 99, 10080, sevenDayReset)] };
    expect(await claudeStatuslineSource(dir, identity).instead(account('/h/.claude'), disagreeing, NOW)).toBeNull();
    expect(String(warn.mock.calls[0]?.[0])).toContain('quota.source-mismatch');
    warn.mockRestore();
  });

  it('leaves it to /usage when the status line is stale, /usage never answered, or not within the hour', async () => {
    const source = claudeStatuslineSource(dir, identity);
    await writeRecord(dir, recordOf(AFTER, '/h/.claude', at(-FRESH_MS - 1000))!);
    await markProbed(dir, '/h/.claude', at(-60_000));
    expect(await source.instead(account('/h/.claude'), previous, NOW)).toBeNull();
    await writeRecord(dir, recordOf(AFTER, '/h/other', at(-60_000))!);
    expect(await source.instead(account('/h/other'), previous, NOW)).toBeNull();
    await markProbed(dir, '/h/other', at(-PROBE_AT_LEAST_EVERY_MS - 1000));
    expect(await source.instead(account('/h/other'), previous, NOW)).toBeNull();
  });

  it('has newer windows only when its reading is newer, and none that already reset', async () => {
    const source = claudeStatuslineSource(dir, identity);
    await writeRecord(dir, recordOf(AFTER, '/h/.claude', at(-60_000))!);
    expect((await source.newer('/h/.claude', at(-120_000).toISOString(), NOW))?.windows.map((w) => w.id)).toEqual(['five_hour', 'seven_day']);
    expect(await source.newer('/h/.claude', at(0).toISOString(), NOW)).toBeNull();
    const afterFiveHour = new Date(limits.five_hour.resets_at * 1000 + 1000);
    const later = await source.newer('/h/.claude', at(-120_000).toISOString(), afterFiveHour);
    expect(later?.windows.map((w) => w.id) ?? []).not.toContain('five_hour');
  });
});

describe('account-status with a usage source', () => {
  it('a refresh the person asked for (↻, after a login) asks the CLI itself; a scheduled one may use the source', async () => {
    const ref = account('/h/.claude');
    const probe = vi.fn(async (_account: AccountRef, _previous?: AccountStatus, _options?: { cliOnly?: boolean }) => ({ ...baseStatus(ref, NOW), state: 'ok' as const }));
    let stored: Snapshot | null = null;
    const deps: SweepDeps = { list: async () => ({ accounts: [ref], janusAvailable: false }), probe, read: async () => stored, write: async (snapshot) => { stored = snapshot; }, now: () => NOW };
    await sweep('manual', deps);
    await sweep('schedule', deps);
    expect(probe.mock.calls.map((call) => call[2]?.cliOnly)).toEqual([true, false]);
  });

  it('a report shows the source\'s newer five-hour and weekly numbers, the others as they were', async () => {
    const ref = account('/h/.claude');
    let stored: Snapshot | null = null;
    const deps: SweepDeps = {
      list: async () => ({ accounts: [ref], janusAvailable: false }),
      probe: async () => ({ ...baseStatus(ref, at0()), state: 'ok', method: 'claude-cli-usage', windows: [usageWindow('five_hour', '5 小時', 10, 300, null), usageWindow('seven_day_fable', '本週 Fable', 21, 10080, null)] }),
      read: async () => stored,
      write: async (snapshot) => { stored = snapshot; },
      now: () => NOW,
    };
    function at0() { return new Date(NOW.getTime() - 10 * 60_000); }
    const remove = addUsageSource({
      provider: 'claude',
      method: 'claude-statusline',
      instead: async () => null,
      probed: async () => undefined,
      newer: async (home) => (home === '/h/.claude' ? { at: NOW.toISOString(), windows: [{ ...usageWindow('five_hour', '5 小時', 13, 300, null), observedAt: NOW.toISOString(), source: 'claude-statusline' as const }] } : null),
    });
    try {
      await sweep('manual', deps);
      const [shown] = (await getAccountStatus(deps)).accounts;
      expect(shown!.windows.map((w) => [w.id, w.usedPercent, w.observedAt])).toEqual([['five_hour', 13, NOW.toISOString()], ['seven_day_fable', 21, at0().toISOString()]]);
      // Nothing written: the snapshot keeps the probe's reading.
      expect(stored!.accounts[0]!.windows[0]!.usedPercent).toBe(10);
    } finally {
      remove();
    }
  });
});
