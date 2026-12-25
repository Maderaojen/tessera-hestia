import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGY_USAGE_ARGS, mapAgyUsage, probeAgy, runAgyUsage } from '../../src/account-readers/agy.js';
import type { AccountRef } from '../../src/account-readers/types.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const USAGE = readFileSync(path.join(FIXTURES, 'agy-usage.1.5.3.json'), 'utf8');
const SIGNED_OUT = readFileSync(path.join(FIXTURES, 'agy-usage-signed-out.1.5.3.txt'), 'utf8');
const NOW = new Date('2026-11-13T10:40:00Z');
const account: AccountRef = {
  id: 'native:gemini:default', provider: 'gemini', name: 'default', source: 'native',
  home: '/tmp/.gemini', launch: ['agy'], env: {}, unsetEnv: [],
};

function withFractions(fractions: Record<string, number>): string {
  const parsed = JSON.parse(USAGE);
  for (const group of parsed.command.data.groups) {
    for (const bucket of group.buckets) if (bucket.id in fractions) bucket.remaining_fraction = fractions[bucket.id];
  }
  return JSON.stringify(parsed);
}

describe('mapAgyUsage (Agy 1.5.3 `/usage` print mode, JSON)', () => {
  it('reads the Gemini group as the account 5-hour and 7-day windows, others as extras', () => {
    const status = mapAgyUsage(account, { stdout: USAGE, code: 0, signedOut: false }, NOW);
    expect(status).toMatchObject({ state: 'ok', method: 'agy-cli-usage', error: null, fetchedAt: NOW.toISOString() });
    expect(status.windows.map((w) => w.id)).toEqual([
      'five_hour', 'seven_day', 'seven_day_claude_and_gpt_models', 'five_hour_claude_and_gpt_models', 'seven_day_gemini_4_argon',
    ]);
    const five = status.windows.find((w) => w.id === 'five_hour')!;
    expect(five).toMatchObject({ label: '5 小時', usedPercent: 0, remainingPercent: 100, windowMinutes: 300 });
    expect(five.resetsAt).toMatch(/^2026-11-13T\d\d:\d\d:\d\d\.000Z$/);
    const week = status.windows.find((w) => w.id === 'seven_day')!;
    expect(week).toMatchObject({ label: '7 天', windowMinutes: 10080 });
    expect(status.windows.find((w) => w.id === 'five_hour_claude_and_gpt_models')!.label).toBe('5 小時（Claude and GPT models）');
  });

  it('keeps a bucket of an unknown window under its own id', () => {
    const parsed = JSON.parse(USAGE);
    parsed.command.data.groups[2].buckets[0].window = 'daily';
    const status = mapAgyUsage(account, { stdout: JSON.stringify(parsed), code: 0, signedOut: false }, NOW);
    expect(status.windows.at(-1)).toMatchObject({ id: 'agy_gemini_argon_wtu_weekly', label: 'Gemini 4 Argon Weekly Limit', windowMinutes: null });
  });

  it('turns the remaining fraction into used percent', () => {
    const status = mapAgyUsage(account, { stdout: withFractions({ 'gemini-5h': 0, 'gemini-weekly': 0.4567 }), code: 0, signedOut: false }, NOW);
    expect(status.windows.find((w) => w.id === 'five_hour')).toMatchObject({ usedPercent: 100, remainingPercent: 0 });
    expect(status.windows.find((w) => w.id === 'seven_day')!.usedPercent).toBeCloseTo(54.3, 5);
  });

  it('finds the JSON after lines Agy logs above it', () => {
    const status = mapAgyUsage(account, { stdout: `Fetching quota...\n${USAGE}`, code: 0, signedOut: false }, NOW);
    expect(status.state).toBe('ok');
  });

  it('says signed out when Agy asks for a sign-in', () => {
    const status = mapAgyUsage(account, { stdout: SIGNED_OUT, code: null, signedOut: true }, NOW);
    expect(status).toMatchObject({ state: 'unauthenticated', problem: { code: 'signed_out' }, windows: [] });
    expect(status.error).toContain('登入');
  });

  it('reports the error Agy gives, and output it cannot read', () => {
    const failed = mapAgyUsage(account, { stdout: '{"status":"ERROR","error":"backend unavailable"}', code: 1, signedOut: false }, NOW);
    expect(failed).toMatchObject({ state: 'error', problem: { code: 'no_answer' }, error: 'backend unavailable' });
    const garbage = mapAgyUsage(account, { stdout: 'panic: something', code: 2, signedOut: false }, NOW);
    expect(garbage).toMatchObject({ state: 'error', problem: { code: 'unreadable' } });
    expect(garbage.error).toBeTruthy();
    const empty = mapAgyUsage(account, { stdout: '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}', code: 0, signedOut: false }, NOW);
    expect(empty.state).toBe('error');
  });
});

// A stand-in for `agy`: prints a fixture, or behaves as signed out (prints
// the sign-in prompt and waits, as the real one does for 60 s).
function fakeAgy(mode: 'ok' | 'signed_out' | 'hang'): string[] {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-agy-'));
  const script = path.join(dir, 'agy.mjs');
  const body = mode === 'ok'
    ? `if (process.argv.slice(2).join(' ') !== ${JSON.stringify(AGY_USAGE_ARGS.join(' '))}) process.exit(9);
       process.stdout.write(${JSON.stringify(USAGE)});`
    : mode === 'signed_out'
      ? `process.stdout.write('Authentication required. Please visit the URL to log in:\\n'); setTimeout(() => {}, 60000);`
      : 'setTimeout(() => {}, 60000);';
  writeFileSync(script, body);
  return [process.execPath, script];
}

describe('runAgyUsage / probeAgy', () => {
  it('runs `agy -p /usage` and maps what it prints', async () => {
    const status = await probeAgy({ ...account, launch: fakeAgy('ok') }, () => NOW);
    expect(status.state).toBe('ok');
    expect(status.windows.length).toBeGreaterThan(1);
  });

  it('stops at once when Agy asks for a sign-in, instead of waiting its 60 s', async () => {
    const started = Date.now();
    const status = await probeAgy({ ...account, launch: fakeAgy('signed_out') }, () => NOW);
    expect(status.state).toBe('unauthenticated');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('gives up after its timeout', async () => {
    await expect(runAgyUsage(fakeAgy('hang'), {}, [], 300)).rejects.toThrow(/timed out/);
  });

  it('says not installed when the command is missing', async () => {
    const status = await probeAgy({ ...account, launch: ['/nonexistent/agy'] }, () => NOW);
    expect(status.state).toBe('not_installed');
  });
});
