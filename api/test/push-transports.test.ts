import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TRANSPORTS, parseReference, parseSubscription, resolve } from '../src/push/transports.js';
import { defineTransport } from '../src/push/transport.js';

describe('push transports', () => {
  it('gives each stored shape to its own transport, and none to a shape nobody knows', () => {
    expect(resolve({ endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' }, createdAt: 'x' })?.transport.id).toBe('web-push');
    expect(resolve({ relay: { endpoint: 'https://relay.example/v1/send', credential: 'c' }, createdAt: 'x' })?.transport.id).toBe('relay');
    expect(resolve({ somethingNew: { id: 1 }, createdAt: 'x' })).toBeNull();
  });

  it('stores a target so that the same transport reads it back as the same subscription', () => {
    const targets: Record<string, unknown> = {
      'web-push': { endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' } },
      relay: { endpoint: 'https://relay.example/v1/send', credential: 'c' },
    };
    for (const transport of TRANSPORTS) {
      const target = targets[transport.id];
      const back = resolve(transport.stored(target));
      expect(back?.transport).toBe(transport);
      expect(back && transport.identity(back.target)).toBe(transport.identity(target));
    }
  });

  it('takes a new transport by adding it to the list alone', () => {
    const pigeon = defineTransport<{ loft: string }>({
      id: 'pigeon',
      readsContent: true,
      subscribeRequest: z.object({ loft: z.string() }).transform(({ loft }) => ({ target: { loft }, fetchesNotices: false })),
      referenceRequest: z.object({ loft: z.string() }).transform(({ loft }) => `pigeon:${loft}`),
      target: (entry) => (typeof entry.loft === 'string' ? { loft: entry.loft } : null),
      stored: (target) => ({ loft: target.loft }),
      identity: (target) => `pigeon:${target.loft}`,
      where: (target) => target.loft,
      send: async () => {},
    });
    const all = [...TRANSPORTS, pigeon];
    expect(resolve({ loft: 'roof' }, all)?.transport).toBe(pigeon);
    expect(parseSubscription({ loft: 'roof', hostId: 'lab' }, all)).toMatchObject({ transport: pigeon, target: { loft: 'roof' } });
    expect(parseReference({ loft: 'roof' }, all)).toBe('pigeon:roof');
    expect(parseSubscription({ loft: 'roof' })).toHaveProperty('error');
  });

  it('lets each transport read its own requests, and names the problem when none does', () => {
    const browser = parseSubscription({ endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' }, hostId: 'lab' });
    expect(browser).toMatchObject({ target: { endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' } }, fetchesNotices: false });
    expect('transport' in browser && browser.transport.id).toBe('web-push');
    const app = parseSubscription({ relay: { endpoint: 'https://relay.example/v1/send', credential: 'c' } });
    expect('transport' in app && app.transport.id).toBe('relay');
    expect(parseSubscription({ relay: { endpoint: 'http://relay.example/v1/send', credential: 'c' } })).toHaveProperty('error');
    expect(parseSubscription({ endpoint: 'nope' })).toHaveProperty('error');
    expect(parseReference({ endpoint: 'https://push.example/a' })).toBe('https://push.example/a');
    expect(parseReference({ credential: 'c' })).toBe('relay:c');
    expect(parseReference({ neither: 1 })).toBeNull();
  });
});
