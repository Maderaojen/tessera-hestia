import { describe, expect, it, vi } from 'vitest';
import { newLaunchGuard } from '../../src/contract/launch-guard.js';
import type { ScreenReading } from '../../src/launch-guard/decide.js';
import { createFirstMessage, type FirstMessagePorts } from '../../src/launch-guard/first-message.js';

const NOW = new Date('2026-12-25T10:00:00.000Z');
const MENU: ScreenReading = { screen: { kind: 'update_prompt' } as ScreenReading['screen'], tail: '1. Update now\n2. Skip' };

function firstMessage(patch: Partial<FirstMessagePorts> = {}) {
  const ports = {
    readScreen: vi.fn(async (): Promise<ScreenReading | null> => MENU),
    answerScreen: vi.fn(async () => 'answered' as const),
    checkDelivered: vi.fn(async () => 'exact' as const),
    ...patch,
  };
  return { ports, steps: createFirstMessage(ports) };
}

describe('the look before a first message', () => {
  it('answers an update menu for the user, typing nothing yet', async () => {
    const { ports, steps } = firstMessage();
    const { look, guard } = await steps.look('s1', newLaunchGuard(), NOW);
    expect(look).toEqual({ do: 'answered' });
    expect(guard).toMatchObject({ answered: { kind: 'update_prompt', at: NOW.toISOString() }, noticeAt: null });
    expect(ports.answerScreen).toHaveBeenCalledOnce();
    expect(ports.readScreen).toHaveBeenCalledOnce();
  });

  it('an answer not confirmed is the user\'s, with what the screen shows now, told once', async () => {
    const after: ScreenReading = { ...MENU, tail: 'still here' };
    const { steps } = firstMessage({
      readScreen: vi.fn<FirstMessagePorts['readScreen']>().mockResolvedValueOnce(MENU).mockResolvedValue(after),
      answerScreen: async () => 'unsure',
    });
    const { look, guard } = await steps.look('s1', newLaunchGuard(), NOW);
    expect(look).toMatchObject({ do: 'notice', about: 'answer_unsure', tail: 'still here' });
    expect(guard).toMatchObject({ noticeAt: NOW.toISOString(), tail: 'still here' });
    expect((await steps.look('s1', guard, NOW)).look).toEqual({ do: 'wait' });
  });

  it('a screen that can\'t be read is waited on', async () => {
    const { steps } = firstMessage({ readScreen: async () => null });
    expect((await steps.look('s1', newLaunchGuard(), NOW)).look).toEqual({ do: 'wait' });
  });
});

describe('after it was typed', () => {
  it('says what the transcript shows and what that means', async () => {
    const { steps } = firstMessage({ checkDelivered: async () => 'partial' });
    const sent = { sentAt: NOW.toISOString(), now: NOW };
    expect(await steps.arrived('s1', 'x', { ...sent, resent: 0 })).toEqual({ delivered: 'partial', verdict: 'resend' });
    expect(await steps.arrived('s1', 'x', { ...sent, resent: 1 })).toEqual({ delivered: 'partial', verdict: 'failed' });
  });

  it('a CLI that quit to finish updating is started again once', async () => {
    const { steps } = firstMessage({ readScreen: async () => ({ screen: { kind: 'cli_updated' } as ScreenReading['screen'], tail: 'Please restart' }) });
    expect(await steps.afterExit('s1', newLaunchGuard())).toEqual({ relaunch: true, tail: 'Please restart' });
    expect(await steps.afterExit('s1', { ...newLaunchGuard(), relaunches: 1 })).toEqual({ relaunch: false, tail: 'Please restart' });
  });
});
