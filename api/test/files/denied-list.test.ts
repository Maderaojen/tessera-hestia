import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDeniedList, type DeniedPathsInput } from '../../src/denied-paths/index.js';
import { darwinPrivateData, linuxPrivateData } from '../../src/host-platform/index.js';

// The one list (§4.1) as it is made:
// Hestia's own state in the tier nothing unlocks, the user's keys and the
// platform's private data locked, the system's virtual files always.

const input = (overrides: Partial<DeniedPathsInput> = {}): DeniedPathsInput => ({
  home: '/home/me', stateDir: '/home/me/.config/madera/hestia', maderaHome: '/home/me/.config/madera', dialogueRoot: '/home/me/.config/madera/hestia/dialogue',
  cwd: '/opt/hestia/api', codexHome: '/home/me/.codex', accountHomes: ['/home/me/.config/madera/janus/a', '/srv/acct'], privateData: linuxPrivateData('/home/me'), ...overrides,
});
const tierOf = (entries: ReturnType<typeof buildDeniedList>, target: string) => entries.find((entry) => entry.path === target)?.tier;

describe('buildDeniedList', () => {
  it('Hestia\'s own state and the virtual files are always; keys and logins locked', () => {
    const entries = buildDeniedList(input());
    expect(tierOf(entries, '/home/me/.config/madera/hestia')).toBe('always');
    expect(tierOf(entries, '/home/me/.config/madera')).toBe('always');
    expect(tierOf(entries, '/opt/hestia/api/.env')).toBe('always');
    for (const target of ['/proc', '/sys', '/dev']) expect(tierOf(entries, target)).toBe('always');
    for (const target of ['/home/me/.ssh', '/home/me/.netrc', '/home/me/.codex/auth.json', '/home/me/.claude.json', '/srv/acct/auth.json', '/home/me/.mozilla', '/home/me/.local/share/keyrings']) {
      expect([target, tierOf(entries, target)]).toEqual([target, 'locked']);
    }
  });

  it('Agy\'s login and browser profile, and the old Gemini CLI\'s login, are locked (in every account\'s home too)', () => {
    // Agy 1.5.8 keeps its token at antigravity-cli/antigravity-oauth-token on
    // Linux (the keychain on macOS) and its browser's profile, logins and
    // cookies in antigravity-browser-profile; oauth_creds.json is the old
    // Gemini CLI's, still on disk where it ran (pulsar, quasar, 2026-11-22).
    const entries = buildDeniedList(input());
    for (const target of [
      '/home/me/.gemini/antigravity-cli/antigravity-oauth-token',
      '/home/me/.gemini/antigravity-browser-profile',
      '/home/me/.gemini/oauth_creds.json',
      '/srv/acct/antigravity-cli/antigravity-oauth-token',
      // A Janus Agy account is a HOME of its own (Janus 0.3.0).
      '/home/me/.config/madera/janus/a/.gemini/antigravity-cli/antigravity-oauth-token',
      '/home/me/.config/madera/janus/a/.gemini/antigravity-browser-profile',
    ]) {
      expect([target, tierOf(entries, target)]).toEqual([target, 'locked']);
    }
  });

  it('the dialogue archive only when it is outside the state folders; each path once', () => {
    expect(buildDeniedList(input()).some((entry) => entry.path.endsWith('/dialogue'))).toBe(false);
    expect(tierOf(buildDeniedList(input({ dialogueRoot: '/data/archive' })), '/data/archive')).toBe('always');
    const paths = buildDeniedList(input()).map((entry) => entry.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('macOS\'s private data: browsers, password managers, keychains, Messages, Mail; /dev', () => {
    const entries = buildDeniedList(input({ home: '/Users/me', privateData: darwinPrivateData('/Users/me') }));
    for (const name of ['Library/Keychains', 'Library/Messages', 'Library/Mail', 'Library/Safari', 'Library/Cookies', 'Library/Application Support/Google/Chrome', 'Library/Group Containers/2BUA8C4S2C.com.1password']) {
      expect([name, tierOf(entries, path.join('/Users/me', name))]).toEqual([name, 'locked']);
    }
    expect(tierOf(entries, '/Library/Keychains')).toBe('locked');
    expect(tierOf(entries, '/dev')).toBe('always');
  });
});
