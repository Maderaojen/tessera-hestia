import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { getAccountStatus } from '../../src/account-status/index.js';
import { accountRemainingPercent, createAccountLimits, mostHeadroom } from '../../src/account-status/limits.js';

vi.mock('../../src/account-status/index.js', () => ({ getAccountStatus: vi.fn() }));

let dir: string;
let file: string;
let now: Date;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'account-limits-'));
  file = path.join(dir, 'account-limits.json');
  now = new Date('2026-10-03T13:40:00.000Z');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function limits() {
  const store = jsonFileStore({ path: file, empty: () => ({ version: 1 as const, accounts: {} }) });
  return createAccountLimits(store, () => now);
}

describe('account limits', () => {
  it('tells which account is over its limit until that limit resets', async () => {
    const accounts = limits();
    await accounts.record('janus:claude:work', '2026-10-03T15:30:00.000Z');
    expect(await accounts.limitedUntil('janus:claude:work')).toBe('2026-10-03T15:30:00.000Z');
    expect(await accounts.limitedUntil('janus:claude:personal')).toBeNull();
    now = new Date('2026-10-03T15:30:00.001Z');
    expect(await accounts.limitedUntil('janus:claude:work')).toBeNull();
  });

  it('ignores a reset already past, and drops the ones that passed when it writes', async () => {
    const accounts = limits();
    await accounts.record('a', '2026-10-03T14:00:00.000Z');
    await accounts.record('b', '2026-10-03T13:00:00.000Z');
    expect(await accounts.limitedUntil('b')).toBeNull();
    now = new Date('2026-10-03T14:30:00.000Z');
    await accounts.record('c', '2026-10-03T16:00:00.000Z');
    expect(Object.keys(JSON.parse(await readFile(file, 'utf-8')).accounts)).toEqual(['c']);
  });
});

describe('an account\'s remaining quota', () => {
  const account = (patch: Record<string, unknown>) => ({
    id: 'janus:claude:work', state: 'ok', stale: false,
    windows: [
      { id: 'five_hour', remainingPercent: 40 },
      { id: 'seven_day', remainingPercent: 12 },
      { id: 'seven_day_opus', remainingPercent: 1 },
    ],
    ...patch,
  });

  it('the lower of the 5-hour and 7-day windows; per-model ones are left out', async () => {
    vi.mocked(getAccountStatus).mockResolvedValue({ accounts: [account({})] } as never);
    expect(await accountRemainingPercent('janus:claude:work')).toEqual({ remainingPercent: 12 });
  });

  it('nothing for an account that could not be read', async () => {
    vi.mocked(getAccountStatus).mockResolvedValue({ accounts: [account({ state: 'unauthenticated' })] } as never);
    expect(await accountRemainingPercent('janus:claude:work')).toBeNull();
    expect(await accountRemainingPercent('janus:claude:other')).toBeNull();
  });
});

describe('the profile with the most headroom (ADR 0107)', () => {
  const at = new Date('2026-10-03T13:40:00.000Z');
  it('picks that CLI\'s profile with the most left, leaving out one over its limit', () => {
    const candidates = [
      { id: 'claude-a', provider: 'claude', remainingPercent: 40, limitedUntil: null },
      { id: 'claude-b', provider: 'claude', remainingPercent: 90, limitedUntil: '2026-10-03T15:00:00.000Z' },
      { id: 'claude-c', provider: 'claude', remainingPercent: 70, limitedUntil: null },
      { id: 'codex-a', provider: 'codex', remainingPercent: 99, limitedUntil: null },
    ];
    expect(mostHeadroom(candidates, 'claude', at)).toBe('claude-c');
    expect(mostHeadroom(candidates, 'codex', at)).toBe('codex-a');
  });

  it('puts an unknown headroom after every known one, and says none when that CLI has none to run', () => {
    expect(mostHeadroom([
      { id: 'unknown', provider: 'claude', remainingPercent: null, limitedUntil: null },
      { id: 'low', provider: 'claude', remainingPercent: 5, limitedUntil: null },
    ], 'claude', at)).toBe('low');
    expect(mostHeadroom([{ id: 'unknown', provider: 'claude', remainingPercent: null, limitedUntil: null }], 'claude', at)).toBe('unknown');
    expect(mostHeadroom([{ id: 'over', provider: 'claude', remainingPercent: 50, limitedUntil: '2026-10-03T15:00:00.000Z' }], 'claude', at)).toBeNull();
    expect(mostHeadroom([], 'gemini', at)).toBeNull();
  });
});
