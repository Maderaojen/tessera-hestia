import { describe, expect, it } from 'vitest';
import { hasLinkSecret, linkReach, linkSecrets, maskLinkSecrets, parseLinkUrl, sameLinkKey, shareableUrl } from '../../../src/contract/projectLinks.js';

// What a link's address says about itself (contract/projectLinks.ts): the
// warning when one carries a secret, the masked list, the share text, and
// who can open it.

describe('secrets in an address', () => {
  it.each([
    ['https://example.com/?token=abc', ['token']],
    ['https://example.com/?access_token=abc&x=1', ['access_token']],
    ['https://s3.example.com/f?X-Amz-Signature=abc&X-Amz-Credential=def', ['X-Amz-Signature', 'X-Amz-Credential']],
    ['https://example.com/?api_key=abc', ['api_key']],
    ['https://example.com/?sig=abc', ['sig']],
    ['https://example.com/#access_token=abc&state=1', ['access_token']],
    ['https://example.com/?password=hunter2', ['password']],
  ])('%s carries %j', (url, params) => {
    expect(linkSecrets(url).params).toEqual(params);
    expect(hasLinkSecret(url)).toBe(true);
  });

  it('a user name or password before the host', () => {
    expect(linkSecrets('https://user:pass@example.com/').userinfo).toBe(true);
    expect(linkSecrets(['https://token', 'github.com/o/r'].join('@')).userinfo).toBe(true);
  });

  it.each(['https://example.com/', 'https://example.com/?page=2&q=keys', 'https://example.com/?token=', 'https://example.com/tokens/key'])('%s carries none', (url) => {
    expect(hasLinkSecret(url)).toBe(false);
  });

  it('masks the values in the list, and drops them from what is shared', () => {
    const url = 'https://user:pass@example.com/a?token=abc&page=2#sig=zzz';
    expect(maskLinkSecrets(url)).toBe('https://user:•••@example.com/a?token=•••&page=2#sig=•••');
    const shared = shareableUrl(url);
    expect(shared).toBe('https://example.com/a?page=2');
    expect(shared).not.toContain('abc');
    expect(shared).not.toContain('pass');
    expect(shared).not.toContain('zzz');
  });

  it('leaves an address without one as it is', () => {
    expect(maskLinkSecrets('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(shareableUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
  });
});

describe('who can open an address', () => {
  it.each([
    ['https://quasar.tail0000.ts.net/app/', 'tailnet'],
    ['http://100.101.102.103:8080/', 'tailnet'],
    ['http://localhost:5173/', 'local'],
    ['http://127.0.0.1:4792/', 'local'],
    ['http://[::1]:3000/', 'local'],
    ['http://192.168.1.10/', 'private'],
    ['http://10.0.0.2/', 'private'],
    ['http://172.20.0.1/', 'private'],
    ['http://printer.local/', 'private'],
    ['http://nas/', 'private'],
    ['https://example.com/', 'anywhere'],
    ['https://8.8.8.8/', 'anywhere'],
    ['http://172.32.0.1/', 'anywhere'],
  ])('%s: %s', (url, reach) => {
    expect(linkReach(url)).toBe(reach);
  });
});

describe('addresses', () => {
  it('takes http and https only', () => {
    expect(parseLinkUrl('https://example.com')?.href).toBe('https://example.com/');
    expect(parseLinkUrl('javascript:alert(1)')).toBeNull();
    expect(parseLinkUrl('data:text/html,hi')).toBeNull();
  });

  it('compares without a trailing slash or the host\'s case', () => {
    expect(sameLinkKey('https://GitHub.com/o/r/')).toBe(sameLinkKey('https://github.com/o/r'));
  });
});
