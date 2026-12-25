import { afterEach, describe, expect, it, vi } from 'vitest';
import { usageWindow, type UsageWindow } from '../../src/account-readers/types.js';
import { mergeWindows, QUOTA_WINDOW_TUNING, reportMismatches, shownWindow, stampWindows, windowPassed, __resetWindowLogForTests } from '../../src/account-status/windows.js';

const NOW = new Date('2026-12-11T11:12:00Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const WEEK_RESET = '2026-12-11T22:00:00.000Z';
const FIVE_RESET = '2026-12-11T14:00:00.000Z';
const window = (id: string, used: number, resetsAt: string | null, observedAt: string, source: 'claude-cli-usage' | 'claude-statusline', minutes = id === 'five_hour' ? 300 : 10080): UsageWindow =>
  ({ ...usageWindow(id, id, used, minutes, resetsAt), observedAt, source });

afterEach(() => { __resetWindowLogForTests(); vi.restoreAllMocks(); });

describe('stampWindows', () => {
  it('gives each window the reading it came from, keeping one it already has', () => {
    const own = window('seven_day', 9, WEEK_RESET, ago(30), 'claude-cli-usage');
    const [stamped, kept] = stampWindows([usageWindow('five_hour', '5h', 4, 300, FIVE_RESET), own], ago(1), 'claude-statusline');
    expect(stamped).toMatchObject({ observedAt: ago(1), source: 'claude-statusline' });
    expect(kept).toMatchObject({ observedAt: ago(30), source: 'claude-cli-usage' });
  });
});

describe('mergeWindows', () => {
  it('takes each window by when it was read, never an old window under a newer time', () => {
    // quasar 2026-12-11: the status line gave seven_day only; the five hours stay /usage's, with /usage's time.
    const current = [window('five_hour', 20, FIVE_RESET, ago(40), 'claude-cli-usage'), window('seven_day', 85, WEEK_RESET, ago(40), 'claude-cli-usage')];
    const incoming = [window('seven_day', 86, WEEK_RESET, ago(1), 'claude-statusline')];
    const { windows, mismatches } = mergeWindows(current, incoming, NOW, 'claude-statusline');
    expect(windows.map((w) => [w.id, w.usedPercent, w.observedAt, w.source])).toEqual([
      ['five_hour', 20, ago(40), 'claude-cli-usage'],
      ['seven_day', 86, ago(1), 'claude-statusline'],
    ]);
    expect(mismatches).toEqual([]);
  });

  it('keeps /usage when the status line differs past the threshold on the same window, and says so', () => {
    // quasar 2026-12-11 11:10–11:12Z: status line 87%, /usage 99%, same reset.
    const current = [window('seven_day', 99, WEEK_RESET, ago(1), 'claude-cli-usage')];
    const incoming = [window('seven_day', 87, WEEK_RESET, ago(0), 'claude-statusline')];
    const { windows, mismatches } = mergeWindows(current, incoming, NOW, 'claude-statusline');
    expect(windows[0]).toMatchObject({ usedPercent: 99, source: 'claude-cli-usage' });
    expect(mismatches).toEqual([{ id: 'seven_day', kept: current[0], other: incoming[0] }]);
  });

  it('takes a later status line above an older /usage: use only grows within a period', () => {
    // /usage read 40 minutes ago at 60%; the account was used since, the status line now says 80%.
    const current = [window('seven_day', 60, WEEK_RESET, ago(40), 'claude-cli-usage')];
    const incoming = [window('seven_day', 80, WEEK_RESET, ago(1), 'claude-statusline')];
    const { windows, mismatches } = mergeWindows(current, incoming, NOW, 'claude-statusline');
    expect(windows[0]).toMatchObject({ usedPercent: 80, source: 'claude-statusline' });
    expect(mismatches).toEqual([]);
  });

  it('lets the newer one stand when the two agree within the threshold', () => {
    const current = [window('seven_day', 9, WEEK_RESET, ago(30), 'claude-cli-usage')];
    const incoming = [window('seven_day', 9 + QUOTA_WINDOW_TUNING.sourceMismatchPoints, WEEK_RESET, ago(1), 'claude-statusline')];
    expect(mergeWindows(current, incoming, NOW, 'claude-statusline').windows[0]).toMatchObject({ source: 'claude-statusline' });
  });

  it('does not hold on to /usage once its window has reset (a new window is not a mismatch)', () => {
    const current = [window('five_hour', 90, ago(10), ago(70), 'claude-cli-usage')];
    const incoming = [window('five_hour', 3, '2026-12-11T15:50:00.000Z', ago(1), 'claude-statusline')];
    const { windows, mismatches } = mergeWindows(current, incoming, NOW, 'claude-statusline');
    expect(windows[0]).toMatchObject({ usedPercent: 3, source: 'claude-statusline' });
    expect(mismatches).toEqual([]);
  });
});

describe('windowPassed and shownWindow', () => {
  it('is past its reset at the reset time; with no reset known, once a whole window has gone by since it was read', () => {
    expect(windowPassed(window('seven_day', 9, ago(1), ago(30), 'claude-cli-usage'), NOW)).toBe(true);
    expect(windowPassed(window('seven_day', 9, WEEK_RESET, ago(30), 'claude-cli-usage'), NOW)).toBe(false);
    expect(windowPassed(window('five_hour', 9, null, ago(299), 'claude-cli-usage'), NOW)).toBe(false);
    expect(windowPassed(window('five_hour', 9, null, ago(301), 'claude-cli-usage'), NOW)).toBe(true);
    expect(windowPassed({ ...usageWindow('x', 'x', 9, null, null), observedAt: ago(9999) }, NOW)).toBe(false);
  });

  it('shows a window past its reset as reset, with no share used carried over', () => {
    expect(shownWindow(window('five_hour', 80, ago(1), ago(60), 'claude-cli-usage'), NOW)).toMatchObject({ resetPassed: true, usedPercent: 0, remainingPercent: 100 });
    expect(shownWindow(window('five_hour', 80, FIVE_RESET, ago(60), 'claude-cli-usage'), NOW)).not.toHaveProperty('resetPassed');
  });
});

describe('reportMismatches', () => {
  it('logs quota.source-mismatch with both values once per change, no account named', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const kept = window('seven_day', 99, WEEK_RESET, ago(1), 'claude-cli-usage');
    const other = window('seven_day', 87, WEEK_RESET, ago(0), 'claude-statusline');
    reportMismatches('janus:claude:someone', 'claude', [{ id: 'seven_day', kept, other }]);
    reportMismatches('janus:claude:someone', 'claude', [{ id: 'seven_day', kept, other }]);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]![0]);
    expect(line).toContain('quota.source-mismatch');
    expect(line).toContain('claude-cli-usage=99');
    expect(line).toContain('claude-statusline=87');
    expect(line).not.toContain('someone');
    reportMismatches('janus:claude:someone', 'claude', [{ id: 'seven_day', kept, other: { ...other, usedPercent: 88, remainingPercent: 12 } }]);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
