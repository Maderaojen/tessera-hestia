import { describe, expect, it } from 'vitest';
import { linkEndpoints, parseSshAuthorizeLink, readEndpoint, sshAuthorizeLink, type SshAuthorizeLink } from '../src/contract/index.js';

const LINK: SshAuthorizeLink = {
  version: 1,
  username: 'jen',
  addresses: ['box.tail1.ts.net', '100.64.0.1', 'fd7a:115c::1'],
  sshPort: 22,
  hostKeyFingerprints: ['SHA256:uPG2mGtpMXuWtO+XxYmrc5w+HZtd2E/TZQ4PsC3lZVE', 'SHA256:DV1vJVid7mVjYO0Y1Rwop6B01jInQ7P+qJ6JTK4Cqdo'],
  ed25519Seed: 'A'.repeat(42) + 'Q',
  listenerPort: 51234,
  secret: '_-'.repeat(21) + 'g',
  commandName: 'hestia-dev',
  hestiaPort: 4792,
};

describe('ssh-authorize links', () => {
  it('round-trips, under both apps’ schemes, short enough for a QR code', () => {
    const link = sshAuthorizeLink(LINK, 'hestia-dev');
    expect(link.startsWith('hestia-dev://ssh-authorize?v=1&')).toBe(true);
    expect(link.length).toBeLessThan(400);
    expect(parseSshAuthorizeLink(link)).toEqual(LINK);
    expect(parseSshAuthorizeLink(sshAuthorizeLink(LINK))).toEqual(LINK);
    expect(parseSshAuthorizeLink(`  ${sshAuthorizeLink(LINK)}\n`)).toEqual(LINK);
  });

  it('refuses a missing or malformed field', () => {
    const link = new URL(sshAuthorizeLink(LINK));
    for (const field of ['u', 'a', 'p', 'hk', 'ek', 'l', 's', 'n', 'hp', 'v']) {
      const without = new URL(link);
      without.searchParams.delete(field);
      expect(parseSshAuthorizeLink(without.toString()), field).toBeNull();
    }
    const bad = (field: string, value: string) => {
      const url = new URL(link);
      url.searchParams.set(field, value);
      return parseSshAuthorizeLink(url.toString());
    };
    expect(bad('p', '0')).toBeNull();
    expect(bad('l', '70000')).toBeNull();
    expect(bad('ek', 'short')).toBeNull();
    expect(bad('hk', 'MD5:aa')).toBeNull();
    expect(bad('u', 'a b')).toBeNull();
    expect(bad('a', 'evil host/x')).toBeNull();
    expect(bad('n', 'Hestia!')).toBeNull();
  });

  // docs/specs/ssh-servers.md §3.3 經 SSH 轉送的請求: the SSH listener's port, fp.
  it('carries the SSH listener’s port; a link without it, or with a malformed one, still reads (hp is used then)', () => {
    const moved: SshAuthorizeLink = { ...LINK, forwardPort: 14792 };
    const text = sshAuthorizeLink(moved);
    expect(new URL(text).searchParams.get('fp')).toBe('14792');
    expect(parseSshAuthorizeLink(text)).toEqual(moved);
    expect(parseSshAuthorizeLink(sshAuthorizeLink(LINK))).not.toHaveProperty('forwardPort');
    const bad = new URL(text);
    bad.searchParams.set('fp', '70000');
    expect(parseSshAuthorizeLink(bad.toString())).toEqual(LINK);
  });

  // docs/plans/connect-flow.md stage 2: the way in from outside, on the router's own port.
  it('carries addresses with their own port, tried first; an older reader keeps the rest', () => {
    const withOutside: SshAuthorizeLink = { ...LINK, addressesWithPort: [{ host: 'ssh.example.net', port: 2222 }, { host: 'fd00::7', port: 2200 }] };
    const text = sshAuthorizeLink(withOutside);
    expect(text).toContain('ap=ssh.example.net%3A2222');
    expect(parseSshAuthorizeLink(text)).toEqual(withOutside);
    expect(linkEndpoints(withOutside)).toEqual([
      { host: 'ssh.example.net', port: 2222 }, { host: 'fd00::7', port: 2200 },
      { host: 'box.tail1.ts.net', port: 22 }, { host: '100.64.0.1', port: 22 }, { host: 'fd7a:115c::1', port: 22 },
    ]);
    // What a reader from before ap sees: the a addresses on p, the link still valid.
    const older = new URL(text).searchParams;
    expect(older.getAll('a')).toEqual(LINK.addresses);
    expect(parseSshAuthorizeLink(sshAuthorizeLink(LINK))).not.toHaveProperty('addressesWithPort');
  });

  it('refuses a malformed address with a port, and too many addresses in all', () => {
    for (const bad of ['ssh.example.net', 'ssh.example.net:0', 'ssh.example.net:70000', 'a b:22', 'fd00::7:22']) {
      expect(readEndpoint(bad)).toBeNull();
      expect(parseSshAuthorizeLink(`${sshAuthorizeLink(LINK)}&ap=${encodeURIComponent(bad)}`)).toBeNull();
    }
    expect(readEndpoint('[fd00::7]:22')).toEqual({ host: 'fd00::7', port: 22 });
    const many = Array.from({ length: 7 }, (_, i) => `&ap=h${i}.example.net%3A22`).join('');
    expect(parseSshAuthorizeLink(`${sshAuthorizeLink(LINK)}${many}`)).toBeNull();
  });

  it('lists each place once, whichever way it came', () => {
    expect(linkEndpoints({ addresses: ['Box.example.net', 'box.lan'], sshPort: 22, addressesWithPort: [{ host: 'box.example.net', port: 22 }] }))
      .toEqual([{ host: 'box.example.net', port: 22 }, { host: 'box.lan', port: 22 }]);
  });

  it('refuses an unknown version, another kind of link, and anything too long', () => {
    expect(parseSshAuthorizeLink(sshAuthorizeLink(LINK).replace('v=1', 'v=2'))).toBeNull();
    expect(parseSshAuthorizeLink(sshAuthorizeLink(LINK).replace('ssh-authorize', 'pair'))).toBeNull();
    expect(parseSshAuthorizeLink(sshAuthorizeLink(LINK).replace('hestia://', 'https://'))).toBeNull();
    expect(parseSshAuthorizeLink(`${sshAuthorizeLink(LINK)}&x=${'a'.repeat(2048)}`)).toBeNull();
    expect(parseSshAuthorizeLink('not a link')).toBeNull();
    const many = new URL(sshAuthorizeLink(LINK));
    for (let i = 0; i < 9; i++) many.searchParams.append('a', `h${i}`);
    expect(parseSshAuthorizeLink(many.toString())).toBeNull();
  });
});
