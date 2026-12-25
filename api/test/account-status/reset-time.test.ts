import { describe, expect, it } from 'vitest';
import { parseResetText } from '../../src/account-readers/reset-time.js';

// 2026-09-24 14:20 in Taipei.
const NOW = new Date('2026-09-24T06:20:00Z');

describe('parseResetText (Claude /usage wording)', () => {
  it('resolves a time-only reset later today in the named zone', () => {
    expect(parseResetText('Resets 7:10pm (Asia/Taipei)', NOW)).toBe('2026-09-24T11:10:00.000Z');
  });

  it('rolls a time-only reset that already passed over to tomorrow', () => {
    expect(parseResetText('Resets 1pm (Asia/Taipei)', NOW)).toBe('2026-09-25T05:00:00.000Z');
  });

  it('resolves month/day resets, including 12am', () => {
    expect(parseResetText('Resets Sep 25, 12am (Asia/Taipei)', NOW)).toBe('2026-09-24T16:00:00.000Z');
    // Claude Code 2.1.330 says "at" where it used to put a comma.
    expect(parseResetText('Resets Sep 25 at 12am (Asia/Taipei)', NOW)).toBe('2026-09-24T16:00:00.000Z');
    expect(parseResetText('Resets Sep 26 at 5:59am (Asia/Taipei)', NOW)).toBe(parseResetText('Resets Sep 26, 5:59am (Asia/Taipei)', NOW));
    expect(parseResetText('Resets Sep 26, 5:59am (Asia/Taipei)', NOW)).toBe('2026-09-25T21:59:00.000Z');
  });

  it('reads "Resets Dec 18 at 12am", with and without its zone (Claude Code 2.1.345, 2026-12-11)', () => {
    const now = new Date('2026-12-11T11:12:00Z');
    expect(parseResetText('Resets Dec 18 at 12am (Asia/Taipei)', now)).toBe('2026-12-17T16:00:00.000Z');
    expect(parseResetText('Resets Dec 18 at 12am', now, 'Asia/Taipei')).toBe('2026-12-17T16:00:00.000Z');
    expect(parseResetText('Resets Dec 12 at 6am (Asia/Taipei)', now)).toBe('2026-12-11T22:00:00.000Z');
  });

  it('moves a date that would be in the past into next year', () => {
    expect(parseResetText('Resets Jan 2, 3pm (UTC)', new Date('2026-12-31T10:00:00Z'))).toBe('2027-01-02T15:00:00.000Z');
  });

  it('honours DST in the named zone', () => {
    // US DST ends 2026-11-01 02:00 → 3am is EST (UTC-5).
    expect(parseResetText('Resets Nov 1, 3am (America/New_York)', NOW)).toBe('2026-11-01T08:00:00.000Z');
    expect(parseResetText('Resets Oct 30, 3am (America/New_York)', NOW)).toBe('2026-10-30T07:00:00.000Z');
  });

  it('falls back to the default zone and rejects wording it does not understand', () => {
    expect(parseResetText('Resets 7pm', NOW, 'UTC')).toBe('2026-09-24T19:00:00.000Z');
    expect(parseResetText('Resets 7pm (Not/AZone)', NOW)).toBeNull();
    expect(parseResetText('Resets in 3 hours', NOW)).toBeNull();
    expect(parseResetText('Resets 13pm (UTC)', NOW)).toBeNull();
  });
});
