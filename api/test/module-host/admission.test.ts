import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAdmission, type Admission, type AdmissionPool } from '../../src/admission/index.js';

// The host's admission (ADR 0107): a resource says its pools, who holds a
// place and who waits; a pass lets in as many as are free, first first,
// one that can't be let in leaving its place to the next; a wake runs a
// pass soon, and passes of one resource never overlap.

let admission: Admission;
afterEach(() => admission?.stop());

/** A resource over one pool kept in memory: admitting moves a waiter to the holders. */
function pool(capacity: number, holders: string[], waiting: string[], refuse: string[] = []) {
  const state = { capacity, holders: [...holders], waiting: [...waiting], admitted: [] as string[] };
  return {
    state,
    resource: {
      id: 'test',
      async pools(): Promise<AdmissionPool[]> {
        return state.waiting.length ? [{ key: 'p', capacity: state.capacity, held: state.holders.length, waiting: [...state.waiting] }] : [];
      },
      async admit(_pool: string, waiter: string) {
        if (refuse.includes(waiter)) return false;
        state.waiting = state.waiting.filter((each) => each !== waiter);
        state.holders.push(waiter);
        state.admitted.push(waiter);
        return true;
      },
    },
  };
}

describe('admission', () => {
  it('lets in as many as are free, first first, and no more', async () => {
    admission = createAdmission({ everyMs: 0 });
    const { state, resource } = pool(3, ['a'], ['b', 'c', 'd']);
    admission.register(resource);
    await admission.reconcile();
    expect(state.admitted).toEqual(['b', 'c']);
    expect(state.waiting).toEqual(['d']);
    // Nothing freed: a second pass lets in no one.
    await admission.reconcile('test');
    expect(state.admitted).toEqual(['b', 'c']);
  });

  it('gives the place of one that can\'t be let in to the next in line', async () => {
    admission = createAdmission({ everyMs: 0 });
    const { state, resource } = pool(1, [], ['b', 'c'], ['b']);
    admission.register(resource);
    await admission.reconcile();
    expect(state.admitted).toEqual(['c']);
    expect(state.waiting).toEqual(['b']);
  });

  it('runs a pass soon after a wake, and one more when woken during a pass', async () => {
    admission = createAdmission({ everyMs: 0 });
    const { state, resource } = pool(1, ['a'], ['b']);
    let passes = 0;
    const counted = { ...resource, pools: async () => { passes += 1; return resource.pools(); } };
    const handle = admission.register(counted);
    handle.wake();
    await new Promise((resolve) => setImmediate(resolve));
    const running = admission.reconcile('test');
    state.holders = [];
    // Woken while a pass runs: another follows it, which sees the freed place.
    handle.wake();
    await new Promise((resolve) => setImmediate(resolve));
    await running;
    await admission.reconcile('test');
    expect(state.admitted).toEqual(['b']);
    expect(passes).toBeGreaterThanOrEqual(2);
  });

  it('keeps going when a resource fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    admission = createAdmission({ everyMs: 0 });
    admission.register({ id: 'broken', pools: async () => { throw new Error('unreadable'); }, admit: async () => true });
    const { state, resource } = pool(1, [], ['b']);
    admission.register(resource);
    await admission.reconcile();
    expect(state.admitted).toEqual(['b']);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
