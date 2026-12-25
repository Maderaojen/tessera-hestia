import { beforeEach, describe, expect, it } from 'vitest';
import { RUNTIME_DEAD_STABILITY_MS, RUNTIME_STARTUP_GIVE_UP_MS, RUNTIME_STARTUP_GRACE_MS } from '../../src/config.js';
import { forgetStartupObservation, judgeStartup } from '../../src/sync/startup.js';
import { trackerFor } from '../../src/sync/tracker.js';

const T0 = Date.parse('2026-09-24T12:00:00.000Z');
const dispatched = new Date(T0).toISOString();
let session = 0;
let id: string;

beforeEach(() => { id = `startup-${session += 1}`; });

describe('judgeStartup — the one post-dispatch rule for every CLI transition', () => {
  it('confirms on alive and waits on unknown, at any time', () => {
    expect(judgeStartup(id, 'a', 'alive', dispatched, null, T0)).toEqual({ verdict: 'confirmed' });
    expect(judgeStartup(id, 'a', 'unknown', dispatched, null, T0 + 10 * RUNTIME_STARTUP_GIVE_UP_MS)).toEqual({ verdict: 'waiting', reason: 'unknown' });
  });

  it('never fails inside the startup grace while nothing says the line ran', () => {
    for (let t = T0; t < T0 + RUNTIME_STARTUP_GRACE_MS; t += 800) {
      expect(judgeStartup(id, 'a', 'dead', dispatched, false, t)).toEqual({ verdict: 'waiting', reason: 'grace' });
    }
  });

  it('a shell still on screen past the grace, with no sign the line ran, is a slow host: waited on up to the give-up time', () => {
    for (let t = T0 + RUNTIME_STARTUP_GRACE_MS; t < T0 + RUNTIME_STARTUP_GIVE_UP_MS; t += 5_000) {
      expect(judgeStartup(id, 'a', 'dead', dispatched, false, t)).toEqual({ verdict: 'waiting', reason: 'slow' });
      expect(judgeStartup(id, 'a', 'dead', dispatched, null, t)).toEqual({ verdict: 'waiting', reason: 'slow' });
    }
  });

  it('the line ran and returned: fails once dead has persisted for the stability window, even inside the grace', () => {
    const at = T0 + 2_000;
    expect(judgeStartup(id, 'a', 'dead', dispatched, true, at)).toEqual({ verdict: 'waiting', reason: 'stabilizing' });
    expect(judgeStartup(id, 'a', 'dead', dispatched, true, at + RUNTIME_DEAD_STABILITY_MS - 1)).toEqual({ verdict: 'waiting', reason: 'stabilizing' });
    expect(judgeStartup(id, 'a', 'dead', dispatched, true, at + RUNTIME_DEAD_STABILITY_MS)).toEqual({ verdict: 'failed', why: 'ended' });
    expect(trackerFor(id).startupDead).toBeUndefined();
  });

  it('past the give-up time with no CLI, fails as timed out once dead has persisted', () => {
    const late = T0 + RUNTIME_STARTUP_GIVE_UP_MS;
    expect(judgeStartup(id, 'a', 'dead', dispatched, false, late)).toEqual({ verdict: 'waiting', reason: 'stabilizing' });
    expect(judgeStartup(id, 'a', 'dead', dispatched, false, late + RUNTIME_DEAD_STABILITY_MS)).toEqual({ verdict: 'failed', why: 'timed_out' });
  });

  it('restarts the stability clock after any non-dead sample', () => {
    const at = T0 + 1_000;
    judgeStartup(id, 'a', 'dead', dispatched, true, at);
    judgeStartup(id, 'a', 'unknown', dispatched, true, at + 100);
    expect(judgeStartup(id, 'a', 'dead', dispatched, true, at + RUNTIME_DEAD_STABILITY_MS)).toEqual({ verdict: 'waiting', reason: 'stabilizing' });
  });

  it('never lets a new attempt inherit an earlier attempt\'s dead observation', () => {
    const at = T0 + 1_000;
    judgeStartup(id, 'first', 'dead', dispatched, true, at);
    expect(judgeStartup(id, 'second', 'dead', dispatched, true, at + RUNTIME_DEAD_STABILITY_MS)).toEqual({ verdict: 'waiting', reason: 'stabilizing' });
  });

  it('keeps waiting when the dispatch time is missing, invalid or in the future', () => {
    const late = T0 + 10 * RUNTIME_STARTUP_GIVE_UP_MS;
    expect(judgeStartup(id, 'a', 'dead', null, true, late)).toEqual({ verdict: 'waiting', reason: 'grace' });
    expect(judgeStartup(id, 'a', 'dead', 'not-a-date', true, late)).toEqual({ verdict: 'waiting', reason: 'grace' });
    expect(judgeStartup(id, 'a', 'dead', new Date(late + 1).toISOString(), true, late)).toEqual({ verdict: 'waiting', reason: 'grace' });
  });

  it('forgetStartupObservation drops a pending dead observation', () => {
    judgeStartup(id, 'a', 'dead', dispatched, true, T0 + 1_000);
    forgetStartupObservation(id);
    expect(trackerFor(id).startupDead).toBeUndefined();
  });
});
