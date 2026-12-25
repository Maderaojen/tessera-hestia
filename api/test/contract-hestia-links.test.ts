import { describe, expect, it } from 'vitest';
import {
  appPairingLink, approvalLink, approvalSetupLink, hestiaLinkKindOfName, parseHestiaLink, receiveLink, webPairingLink, APP_LINK_KINDS,
} from '../src/contract/index.js';

// One read for every link a Hestia app is handed (hestiaLinks.ts): each
// kind's own format, old ones included, and the rest told apart from
// what isn't Hestia's at all.
const BACKEND = 'https://quasar.tail1.ts.net:8443';
const REQUEST = 'AbCdEfGhIjKlMnOpQrStUv';
const RECEIVE = {
  host: 'comet.tail1234.ts.net',
  port: 45123,
  receiveId: 'AAAAAAAAAAAAAAAAAAAAAA',
  publicKey: `BA${'A'.repeat(85)}`,
  name: 'Comet',
};

describe('parseHestiaLink', () => {
  it('reads every connect link, as it always read them', () => {
    expect(parseHestiaLink(appPairingLink(BACKEND, 'code-1'))).toEqual({ kind: 'connect', link: { url: { backendUrl: BACKEND, code: 'code-1' }, ssh: null } });
    expect(parseHestiaLink(appPairingLink(BACKEND, 'code-1', 'hestia-dev'))?.kind).toBe('connect');
    expect(parseHestiaLink(webPairingLink('https://hestia.example', BACKEND, 'code-2'))).toEqual({ kind: 'connect', link: { url: { backendUrl: BACKEND, code: 'code-2' }, ssh: null } });
  });

  it('reads an approval request', () => {
    expect(parseHestiaLink(approvalLink(BACKEND, REQUEST))).toEqual({ kind: 'approve', link: { backendUrl: BACKEND, requestId: REQUEST } });
    expect(parseHestiaLink(`  ${approvalLink(BACKEND, REQUEST, 'hestia-dev')}\n`)?.kind).toBe('approve');
  });

  it('reads a host’s address alone as asking to turn approving on there', () => {
    expect(approvalSetupLink(BACKEND)).toBe(`hestia://approve?url=${encodeURIComponent(BACKEND)}`);
    expect(parseHestiaLink(approvalSetupLink(BACKEND, 'hestia-dev'))).toEqual({ kind: 'approveSetup', link: { backendUrl: BACKEND } });
  });

  it('reads a device waiting to receive a connection', () => {
    const read = parseHestiaLink(receiveLink(RECEIVE));
    expect(read).toEqual({ kind: 'receive', link: { ...RECEIVE, scheme: 'hestia' } });
  });

  it('says a link of an app scheme it can’t read is unsupported, not foreign', () => {
    expect(parseHestiaLink('hestia://teleport?x=1')).toEqual({ kind: 'unsupported', name: 'teleport' });
    // A known kind of a newer version.
    expect(parseHestiaLink(receiveLink(RECEIVE).replace('v=1', 'v=2'))).toEqual({ kind: 'unsupported', name: 'receive' });
    expect(parseHestiaLink(`hestia-dev://approve?r=${REQUEST}`)).toEqual({ kind: 'unsupported', name: 'approve' });
  });

  it('is null for anything else', () => {
    expect(parseHestiaLink('')).toBeNull();
    expect(parseHestiaLink('hello')).toBeNull();
    expect(parseHestiaLink('https://example.com/')).toBeNull();
    expect(parseHestiaLink('otherapp://approve?r=1')).toBeNull();
    expect(parseHestiaLink(`hestia://pair?url=${BACKEND}&x=${'a'.repeat(2100)}#code=1`)).toBeNull();
  });

  it('names each link name’s kind', () => {
    expect(hestiaLinkKindOfName('pair')).toBe('connect');
    expect(hestiaLinkKindOfName('ssh-authorize')).toBe('connect');
    expect(hestiaLinkKindOfName('approve')).toBe('approve');
    expect(hestiaLinkKindOfName('receive')).toBe('receive');
    expect(hestiaLinkKindOfName('teleport')).toBeNull();
    expect([...APP_LINK_KINDS]).toEqual(['connect', 'approve', 'approveSetup', 'receive']);
  });
});
