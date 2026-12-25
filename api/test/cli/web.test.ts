import { describe, expect, it, vi } from 'vitest';
import { webCommand, type WebDeps } from '../../src/cli/web.js';
import { browserCommands, isWsl, openInBrowser } from '../../src/host-platform/browser.js';
import { setDefaultLocale } from '../../src/i18n/index.js';

// `hestia web`: this host's Hestia in this
// machine's browser, signed in with a one-use pairing code.

setDefaultLocale('en-US');
const ORIGIN = 'http://127.0.0.1:4791';

function deps(overrides: Partial<WebDeps> = {}) {
  const printed: string[] = [];
  const errors: string[] = [];
  const all: WebDeps = {
    origin: ORIGIN,
    commandName: 'hestia',
    servesPages: vi.fn(async () => true),
    newPairingCode: vi.fn(async () => ({ code: 'ABC-123', expiresInMs: 180_000 })),
    openBrowser: vi.fn(async () => true),
    remoteSession: false,
    print: (line) => printed.push(line),
    error: (line) => errors.push(line),
    ...overrides,
  };
  return { all, printed, errors };
}

const LINK = `${ORIGIN}/login?mode=add&url=${encodeURIComponent(ORIGIN)}#pair=ABC-123`;

describe('hestia web', () => {
  it('opens the web’s pairing link on the backend’s own origin, and prints it too', async () => {
    const { all, printed } = deps();
    expect(await webCommand([], all)).toBe(0);
    expect(all.openBrowser).toHaveBeenCalledWith(LINK);
    expect(printed.join('\n')).toContain(LINK);
    expect(printed.join('\n')).toContain('3 minutes, once');
  });

  it('only prints the link with --no-open, or over SSH (the browser here isn’t the person’s)', async () => {
    const quiet = deps();
    expect(await webCommand(['--no-open'], quiet.all)).toBe(0);
    expect(quiet.all.openBrowser).not.toHaveBeenCalled();
    expect(quiet.printed.join('\n')).toContain(LINK);

    const remote = deps({ remoteSession: true });
    expect(await webCommand([], remote.all)).toBe(0);
    expect(remote.all.openBrowser).not.toHaveBeenCalled();
    expect(remote.printed[0]).toContain('over SSH');
  });

  it('prints the link when no browser could be opened', async () => {
    const { all, printed } = deps({ openBrowser: vi.fn(async () => false) });
    expect(await webCommand([], all)).toBe(0);
    expect(printed[0]).toContain('Open this link');
    expect(printed).toContain(`  ${LINK}`);
  });

  it('gets no code when the backend has no web pages, and says how to get them', async () => {
    const { all, errors } = deps({ servesPages: vi.fn(async () => false) });
    expect(await webCommand([], all)).toBe(1);
    expect(all.newPairingCode).not.toHaveBeenCalled();
    expect(errors[0]).toContain('HESTIA_WEB_DIR');
  });

  it('says Hestia isn’t running when the backend can’t be reached or gives no code', async () => {
    const down = deps({ servesPages: vi.fn(async () => null) });
    expect(await webCommand([], down.all)).toBe(1);
    expect(down.errors[0]).toMatch(/is it running/);
    const refused = deps({ newPairingCode: vi.fn(async () => null) });
    expect(await webCommand([], refused.all)).toBe(1);
    expect(refused.all.openBrowser).not.toHaveBeenCalled();
  });

  it('refuses an unknown option with its usage, under this install’s name', async () => {
    const { all, errors } = deps({ commandName: 'hestia-dev' });
    expect(await webCommand(['--bogus'], all)).toBe(2);
    expect(errors[0]).toContain('usage: hestia-dev web [--no-open]');
  });
});

describe('opening the browser, per system', () => {
  it('uses open on macOS, xdg-open on Linux, the Windows browser from WSL, nothing elsewhere', () => {
    expect(browserCommands('u', 'darwin', false)).toEqual([{ file: 'open', args: ['u'] }]);
    expect(browserCommands('u', 'linux', false)).toEqual([{ file: 'xdg-open', args: ['u'] }]);
    expect(browserCommands('u', 'linux', true).map((each) => each.file)).toEqual(['wslview', 'explorer.exe']);
    expect(browserCommands('u', 'win32', false)).toEqual([]);
  });

  it('knows WSL by its variables or its kernel', () => {
    expect(isWsl({ WSL_DISTRO_NAME: 'Ubuntu' }, () => '6.8.0')).toBe(true);
    expect(isWsl({}, () => '5.15.153.1-microsoft-standard-WSL2')).toBe(true);
    expect(isWsl({}, () => '6.8.0-49-generic')).toBe(false);
    expect(isWsl({}, () => { throw new Error('no /proc'); })).toBe(false);
  });

  it('tries the next command when one isn’t installed', async () => {
    const launch = vi.fn(async (command: { file: string }) => command.file === 'explorer.exe');
    expect(await openInBrowser('u', { platform: 'linux', wsl: true, launch })).toBe(true);
    expect(launch.mock.calls.map(([command]) => command.file)).toEqual(['wslview', 'explorer.exe']);
    expect(await openInBrowser('u', { platform: 'linux', wsl: false, launch: vi.fn(async () => false) })).toBe(false);
  });
});
