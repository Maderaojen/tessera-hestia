import { describe, expect, it } from 'vitest';
import { readyToBeTold, type CliActivity } from '../../src/sessions/readyToBeTold.js';

const now = new Date('2026-10-06T10:00:00.000Z');
const cli = (patch: Partial<CliActivity> = {}): CliActivity => ({
  running: true, switching: false, phase: 'idle', startupPrompt: null, interaction: false, lastTurnAt: null, lastSentAt: null, ...patch,
});

describe('a CLI is ready to be told', () => {
  const quiet = { lastTurnAt: '2026-10-06T09:59:00.000Z' };
  it('only when up, idle, nothing on screen, not switching or handed off, and quiet for a while', () => {
    expect(readyToBeTold(cli(quiet), false, now)).toBe(true);
    expect(readyToBeTold(cli(), false, now)).toBe(true);
    expect(readyToBeTold(cli({ ...quiet, phase: 'replying' }), false, now)).toBe(false);
    expect(readyToBeTold(cli({ ...quiet, phase: 'awaiting_approval' }), false, now)).toBe(false);
    expect(readyToBeTold(cli({ ...quiet, running: false }), false, now)).toBe(false);
    expect(readyToBeTold(cli({ ...quiet, switching: true }), false, now)).toBe(false);
    expect(readyToBeTold(cli({ ...quiet, interaction: true }), false, now)).toBe(false);
    expect(readyToBeTold(cli({ ...quiet, startupPrompt: 'workspace_trust' }), false, now)).toBe(false);
    expect(readyToBeTold(cli(quiet), true, now)).toBe(false);
    expect(readyToBeTold(cli({ lastTurnAt: '2026-10-06T09:59:45.000Z' }), false, now)).toBe(false);
    expect(readyToBeTold(cli({ ...quiet, lastSentAt: '2026-10-06T09:59:50.000Z' }), false, now)).toBe(false);
  });
});
