import { describe, expect, it } from 'vitest';
import { appPairingLink, parseApprovalLink, parseConnectLink, parseReceiveLink, receiveLink } from '../src/contract/index.js';

// The QR code a device waiting for a pushed connection shows.
const KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
const LINK = { host: 'comet.tail1.ts.net', port: 52731, receiveId: Buffer.alloc(16, 9).toString('base64url'), publicKey: KEY, name: 'Mac · Hestia App' };

describe('receive links', () => {
  it('round-trips in either app’s scheme', () => {
    const link = receiveLink(LINK, 'hestia-dev');
    expect(link.startsWith('hestia-dev://receive?v=1&')).toBe(true);
    expect(parseReceiveLink(link)).toEqual({ ...LINK, scheme: 'hestia-dev' });
    expect(parseReceiveLink(receiveLink({ ...LINK, name: null }))).toEqual({ ...LINK, name: null, scheme: 'hestia' });
    expect(link.length).toBeLessThan(300);
  });

  it('carries no comparison code and no secret: only what anyone looking at the screen sees', () => {
    const query = new URL(receiveLink(LINK)).searchParams;
    expect([...query.keys()].sort()).toEqual(['h', 'i', 'k', 'n', 'p', 'v']);
  });

  it('refuses anything else', () => {
    const swap = (key: string, value: string) => {
      const url = new URL(receiveLink(LINK));
      url.searchParams.set(key, value);
      return url.toString();
    };
    expect(parseReceiveLink(swap('h', '100.101.102.103'))).toBeNull();
    expect(parseReceiveLink(swap('h', 'comet.example.com'))).toBeNull();
    expect(parseReceiveLink(swap('p', '80'))).toBeNull();
    expect(parseReceiveLink(swap('p', '70000'))).toBeNull();
    expect(parseReceiveLink(swap('i', 'short'))).toBeNull();
    expect(parseReceiveLink(swap('k', Buffer.alloc(65, 2).toString('base64url')))).toBeNull();
    expect(parseReceiveLink(swap('v', '2'))).toBeNull();
    expect(parseReceiveLink(receiveLink(LINK).replace('hestia://receive', 'https://receive'))).toBeNull();
    expect(parseReceiveLink(`${receiveLink(LINK)}&x=${'a'.repeat(600)}`)).toBeNull();
    expect(parseReceiveLink('not a link')).toBeNull();
  });

  it('a long or odd name is cut to one line', () => {
    expect(parseReceiveLink(receiveLink({ ...LINK, name: `a\nb${'c'.repeat(100)}` }))?.name).toBe(`a b${'c'.repeat(77)}`);
  });

  it('is neither a connect link nor an approval link', () => {
    expect(parseConnectLink(receiveLink(LINK))).toBeNull();
    expect(parseApprovalLink(receiveLink(LINK))).toBeNull();
    expect(parseReceiveLink(appPairingLink('https://q.ts.net', 'CODE'))).toBeNull();
  });
});
