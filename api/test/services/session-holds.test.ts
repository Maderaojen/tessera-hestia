import { afterEach, describe, expect, it } from 'vitest';
import { registerSessionHold, sessionHold } from '../../src/services/session-holds.js';

const undo: (() => void)[] = [];
afterEach(() => { undo.splice(0).forEach((stop) => stop()); });

describe('session holds', () => {
  it('holds nothing with no source registered', async () => {
    expect(await sessionHold('s1')).toEqual({ busy: false, waitingUntil: null });
  });

  it('takes what the sources say, and one failing leaves the others', async () => {
    undo.push(registerSessionHold(async () => { throw new Error('gone'); }));
    undo.push(registerSessionHold(async (id) => (id === 's1' ? { busy: true, waitingUntil: '2026-10-03T15:32:00.000Z' } : null)));
    expect(await sessionHold('s1')).toEqual({ busy: true, waitingUntil: '2026-10-03T15:32:00.000Z' });
    expect(await sessionHold('s2')).toEqual({ busy: false, waitingUntil: null });
  });
});
