import { describe, expect, it } from 'vitest';
import { SESSION_LINK_PARAMS, sessionLink } from '../../src/contract/links.js';

// The frontend links the backend hands out, as the chat reads them.
describe('sessionLink', () => {
  it('is the chat, opening a branch line or a delegation when asked', () => {
    expect(sessionLink('s-1')).toBe('/session/s-1');
    expect(sessionLink('s-1', { fork: 'f1' })).toBe('/session/s-1?fork=f1');
    expect(sessionLink('s-1', { delegation: 'd1' })).toBe('/session/s-1?delegation=d1');
    expect(sessionLink('s-1', { fork: 'a b&c' })).toBe('/session/s-1?fork=a%20b%26c');
  });

  it('names the parameters the chat reads', () => {
    expect(SESSION_LINK_PARAMS).toEqual({ fork: 'fork', delegation: 'delegation' });
  });
});
