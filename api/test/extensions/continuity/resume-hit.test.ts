import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createContinuity } from '../../../src/extensions/continuity/engine.js';
import { decodeContinuityState, emptyContinuityState } from '../../../src/extensions/continuity/state.js';
import { USER_RESUME_SOON_MS } from '../../../src/extensions/continuity/policy.js';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { fakePorts, hit, newWorld, sessionView, type World } from './fake-ports.js';

// A limit hit nothing carries on from (the mode off, as it is by default;
// no reset time; the daily cap reached) is offered in the conversation:
// carry on from this one hit, or from now on (docs/specs/continuity.md
// 「在對話裡接續」).

let dir: string;
let world: World;

function makeEngine(defaults: (state: ReturnType<typeof emptyContinuityState>) => void = () => undefined) {
  const file = path.join(dir, 'continuity.json');
  const empty = () => {
    const state = emptyContinuityState();
    defaults(state);
    return state;
  };
  return createContinuity(fakePorts(world), jsonFileStore({ path: file, empty, decode: decodeContinuityState }));
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'continuity-resume-hit-'));
  world = newWorld();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('a limit hit with the mode off', () => {
  it('is offered in the conversation, and the push says it can be turned on there', async () => {
    const engine = makeEngine();
    await engine.scan();
    const view = await engine.getSession('s1');
    expect(view.pending).toBeNull();
    expect(view.unhandledHit).toEqual({ conversationId: 'c1', hit, reason: 'off' });
    await flush();
    expect(world.notices).toEqual([{ sessionId: 's1', body: expect.stringMatching(/重置。可開啟對話.*自動繼續/) }]);
  });

  it('is no longer offered once the conversation has moved past it', async () => {
    const engine = makeEngine();
    await engine.scan();
    world.hits.set('s1', null);
    expect((await engine.getSession('s1')).unhandledHit).toBeNull();
  });

  it('an old hit seen for the first time is not offered', async () => {
    world.hits.set('s1', { conversationId: 'c1', hit: { ...hit, at: '2026-09-26T00:00:03.612Z', resetsAt: '2026-09-26T03:30:00.000Z' } });
    const engine = makeEngine();
    await engine.scan();
    expect((await engine.getSession('s1')).unhandledHit).toBeNull();
  });

  it('this once: scheduled for the reset, sent then with the mode still off, the mode untouched', async () => {
    const engine = makeEngine();
    await engine.scan();
    const result = await engine.resumeLimitHit('s1', {});
    expect(result.ok).toBe(true);
    const view = (await engine.getSession('s1'));
    expect(view.pending).toMatchObject({ conversationId: 'c1', by: 'user', wakeAt: '2026-10-03T15:32:00.000Z' });
    expect(view.unhandledHit).toBeNull();
    expect(view.effective.mode).toBe('off');
    expect((await engine.getDefaults()).mode).toBe('off');
    expect(view.history.at(-1)).toMatchObject({ kind: 'scheduled', detail: '2026-10-03T15:32:00.000Z' });
    world.now = new Date('2026-10-03T15:32:00.000Z');
    await engine.runDue();
    expect(world.sent).toEqual([{ sessionId: 's1', text: expect.any(String) }]);
    expect((await engine.getSession('s1')).history.at(-1)?.kind).toBe('resumed');
  });

  it('this once, after the reset already passed: sent shortly', async () => {
    const engine = makeEngine();
    await engine.scan();
    world.now = new Date('2026-10-04T01:00:00.000Z');
    await engine.resumeLimitHit('s1', {});
    expect((await engine.getSession('s1')).pending?.wakeAt).toBe(new Date(world.now.getTime() + USER_RESUME_SOON_MS).toISOString());
    world.now = new Date(world.now.getTime() + USER_RESUME_SOON_MS);
    await engine.runDue();
    expect(world.sent).toHaveLength(1);
  });

  it('from now on: the host default becomes wait_resume, and this hit is scheduled too', async () => {
    const engine = makeEngine();
    await engine.scan();
    await engine.resumeLimitHit('s1', { always: true });
    expect((await engine.getDefaults()).mode).toBe('wait_resume');
    const view = await engine.getSession('s1');
    expect(view.effective.mode).toBe('wait_resume');
    expect(view.pending).toMatchObject({ by: 'user', wakeAt: '2026-10-03T15:32:00.000Z' });
    // The next hit is carried on by itself.
    world.now = new Date('2026-10-03T15:32:00.000Z');
    await engine.runDue();
    world.sessions.set('s1', sessionView());
    world.hits.set('s1', { conversationId: 'c1', hit: { ...hit, at: '2026-10-03T15:40:00.000Z', resetsAt: '2026-10-03T20:30:00.000Z' } });
    await engine.scan();
    expect((await engine.getSession('s1')).pending).toMatchObject({ wakeAt: '2026-10-03T20:32:00.000Z' });
  });

  it('from now on, in a session set to off on its own: its own off goes too', async () => {
    const engine = makeEngine();
    await engine.setSession('s1', { mode: 'off', resumePrompt: 'go on' });
    await engine.scan();
    await engine.resumeLimitHit('s1', { always: true });
    const view = await engine.getSession('s1');
    expect(view.override).toEqual({ resumePrompt: 'go on' });
    expect(view.effective.mode).toBe('wait_resume');
  });

  it('cancelled: offered again while the conversation still ends on it', async () => {
    const engine = makeEngine();
    await engine.scan();
    await engine.resumeLimitHit('s1', {});
    const view = await engine.cancelPending('s1');
    expect(view.pending).toBeNull();
    expect(view.unhandledHit).toEqual({ conversationId: 'c1', hit, reason: 'cancelled' });
  });

  it('asking twice (another device already did) keeps the one carry-on', async () => {
    const engine = makeEngine();
    await engine.scan();
    await engine.resumeLimitHit('s1', {});
    const again = await engine.resumeLimitHit('s1', {});
    expect(again.ok).toBe(true);
    expect((await engine.getSession('s1')).history.filter((event) => event.kind === 'scheduled')).toHaveLength(1);
  });
});

describe('refused', () => {
  it('when nothing is on offer', async () => {
    world.hits.set('s1', null);
    const engine = makeEngine();
    await engine.scan();
    expect(await engine.resumeLimitHit('s1', {})).toMatchObject({ ok: false, status: 409, code: 'no_limit_hit' });
  });

  it('when the conversation moved on since', async () => {
    const engine = makeEngine();
    await engine.scan();
    world.hits.set('s1', null);
    expect(await engine.resumeLimitHit('s1', {})).toMatchObject({ ok: false, status: 409, code: 'no_limit_hit' });
  });

  it('when the CLI gave no reset time', async () => {
    world.hits.set('s1', { conversationId: 'c1', hit: { ...hit, resetsAt: null } });
    const engine = makeEngine();
    await engine.scan();
    expect((await engine.getSession('s1')).unhandledHit).toMatchObject({ reason: 'off' });
    expect(await engine.resumeLimitHit('s1', {})).toMatchObject({ ok: false, status: 409, code: 'limit_reset_unknown' });
    // Not even "from now on": nothing changed.
    expect(await engine.resumeLimitHit('s1', { always: true })).toMatchObject({ ok: false, code: 'limit_reset_unknown' });
    expect((await engine.getDefaults()).mode).toBe('off');
  });
});

describe('with the mode on', () => {
  const on = (state: ReturnType<typeof emptyContinuityState>) => { state.defaults.mode = 'wait_resume'; };

  it('a scheduled hit is not on offer (the card shows the carry-on instead)', async () => {
    const engine = makeEngine(on);
    await engine.scan();
    const view = await engine.getSession('s1');
    expect(view.pending).not.toBeNull();
    expect(view.unhandledHit).toBeNull();
  });

  it('the daily cap reached: offered, and this once is sent past the cap', async () => {
    const engine = makeEngine((state) => { on(state); state.defaults.maxAutoResumesPerDay = 0; });
    await engine.scan();
    expect((await engine.getSession('s1')).unhandledHit).toMatchObject({ reason: 'daily_cap' });
    await engine.resumeLimitHit('s1', {});
    world.now = new Date('2026-10-03T15:32:00.000Z');
    await engine.runDue();
    expect(world.sent).toHaveLength(1);
  });

  it('no reset time: offered (to say so), nothing to schedule', async () => {
    world.hits.set('s1', { conversationId: 'c1', hit: { ...hit, resetsAt: null } });
    const engine = makeEngine(on);
    await engine.scan();
    expect((await engine.getSession('s1')).unhandledHit).toMatchObject({ reason: 'no_reset_time' });
  });
});
