import { describe, expect, it, vi } from 'vitest';
import { createContinuityModule } from '../../../src/extensions/continuity/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { stubModuleHost } from '../../support/module-host.js';

describe('the continuity module', () => {
  it('is made from the real host\'s ports, and not at all from one without conversations', () => {
    expect(createContinuityModule(createModuleHost())?.routes?.map((route) => route.path)).toEqual(['/continuity', '/sessions']);
    expect(createContinuityModule(stubModuleHost())).toBeNull();
  });

  it('says what it holds a session\'s CLI for, once started', async () => {
    const registerHold = vi.fn((_source: (sessionId: string) => Promise<unknown>) => () => {});
    const host = { ...stubModuleHost({ sessions: { registerHold } }), schedule: { every: () => ({ wake() {}, stop() {} }) }, conversations: { list: async () => [] } as never };
    const module = createContinuityModule(host)!;
    expect(registerHold).not.toHaveBeenCalled();
    await module.start?.();
    expect(await registerHold.mock.calls[0]![0]('s1')).toEqual({ busy: false, waitingUntil: null });
  });
});
