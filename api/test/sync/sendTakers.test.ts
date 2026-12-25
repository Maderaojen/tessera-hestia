import { afterEach, describe, expect, it, vi } from 'vitest';
import { addSendTaker, offerSend, type OutgoingSendOffer } from '../../src/sync/sendTakers.js';

const offer: OutgoingSendOffer = {
  sessionId: 's1', conversationId: 'c1', text: '!ls', runtimeId: 'agy', bangUnrecorded: true,
  environment: async () => ({ cwd: '/tmp', env: {} }),
};

const removers: (() => void)[] = [];
afterEach(() => { while (removers.length) removers.pop()!(); });

describe('offerSend', () => {
  it('is taken by nobody when no module takes sends', async () => {
    expect(await offerSend(offer)).toBeNull();
  });

  it('goes to the first module that takes it, with its id', async () => {
    const later = vi.fn(async () => ({ id: 'later' }));
    removers.push(addSendTaker('leaves', async () => null), addSendTaker('takes', async () => ({ id: 'run-1' })), addSendTaker('later', later));
    expect(await offerSend(offer)).toEqual({ module: 'takes', id: 'run-1' });
    expect(later).not.toHaveBeenCalled();
  });

  it('counts a module that throws as not taking it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    removers.push(addSendTaker('broken', async () => { throw new Error('boom'); }), addSendTaker('takes', async () => ({ id: 'x' })));
    expect(await offerSend(offer)).toEqual({ module: 'takes', id: 'x' });
  });

  it('stops offering to a module once removed', async () => {
    const remove = addSendTaker('takes', async () => ({ id: 'x' }));
    remove();
    expect(await offerSend(offer)).toBeNull();
  });
});
