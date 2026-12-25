import { describe, expect, it, vi } from 'vitest';
import { newLaunchGuard } from '../../src/contract/launch-guard.js';
import type { SessionView } from '../../src/spawn/ports.js';
import { makeWayForRelaunch, startupAgain } from '../../src/spawn/relaunch.js';
import { newStartup } from '../../src/spawn/startup.js';

const AT = '2026-12-25T00:00:00.000Z';
const child = (over: Partial<SessionView> = {}): SessionView => ({
  running: true, switching: false, phase: 'idle', lastTurnAt: null, lastSentAt: null, profileId: 'p', provider: 'claude',
  launching: false, startupPrompt: null, interaction: false, lastError: null, ...over,
});
const briefing = { ...newStartup(AT), stage: 'briefing' as const };

describe('starting a delegation or a branch line again', () => {
  const ask = async (input: Partial<Parameters<typeof makeWayForRelaunch>[1]>, outcome: { ok: true; closed: boolean } | { ok: false; reason: 'cli_busy' } = { ok: true, closed: true }) => {
    const closeChild = vi.fn(async () => outcome);
    const refused = await makeWayForRelaunch({ closeChild }, { sessionId: 's1', child: child(), startup: briefing, needsUser: true, ...input });
    return { refused, closed: closeChild.mock.calls.length };
  };

  it('goes ahead with nothing to close when no CLI is up, or its session is gone', async () => {
    expect(await ask({ child: child({ running: false }) })).toEqual({ refused: null, closed: 0 });
    expect(await ask({ child: null })).toEqual({ refused: null, closed: 0 });
  });

  it('closes one stuck before its brief went in, and only that', async () => {
    expect(await ask({})).toEqual({ refused: null, closed: 1 });
    for (const working of [
      { needsUser: false }, { startup: null }, { startup: { ...briefing, deliveredAt: AT } }, { startup: newStartup(AT) }, { child: child({ switching: true }) },
    ]) expect(await ask(working)).toEqual({ refused: 'its CLI is still running', closed: 0 });
  });

  it('says so when the stuck one could not be closed', async () => {
    expect((await ask({}, { ok: false, reason: 'cli_busy' })).refused).toBe('its CLI could not be ended: cli_busy');
  });

  it('starts from the top, the relaunches already done still counted', () => {
    const again = startupAgain({ ...briefing, sentAt: AT, guard: { ...newLaunchGuard(), relaunches: 1 } }, AT);
    expect(again).toMatchObject({ stage: 'workspace', sentAt: null, guard: { relaunches: 1 } });
  });
});
