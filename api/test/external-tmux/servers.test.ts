import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanAll, type ScanDeps } from '../../src/external-tmux/scan.js';
import { isHestiaServer, listServers, resolveServer, runExternalTmux, socketDir } from '../../src/external-tmux/servers.js';
import { createHostPlatform } from '../../src/host-platform/index.js';
import { runtimeDrivers } from '../../src/runtimes/index.js';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

// Short: a unix socket path must stay under about 104 bytes (macOS).
function shortDir(): string {
  const dir = mkdtempSync('/tmp/hta-');
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function listen(file: string): Promise<void> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(file, resolve));
  cleanups.push(() => server.close());
}

describe('the outside tmux servers', () => {
  it('is tmux\'s socket folder for this user', () => {
    expect(socketDir({}, 501)).toBe('/tmp/tmux-501');
    expect(socketDir({ TMUX_TMPDIR: '/run/user/1000' }, 1000)).toBe('/run/user/1000/tmux-1000');
    expect(socketDir({ TMUX_TMPDIR: 'relative' }, 1000)).toBe('/tmp/tmux-1000');
  });

  it('leaves out every Hestia server: its own, another channel\'s, probes and tests', () => {
    expect(isHestiaServer('hestia', 'hestia-dev')).toBe(true);
    expect(isHestiaServer('hestia-dev', 'hestia-dev')).toBe(true);
    expect(isHestiaServer('hestia-command-test-1', 'hestia-dev')).toBe(true);
    expect(isHestiaServer('custom', 'custom')).toBe(true);
    expect(isHestiaServer('default', 'hestia-dev')).toBe(false);
    expect(isHestiaServer('work', 'hestia-dev')).toBe(false);
  });

  it('lists only this user\'s sockets, and resolves a name only under the same rules', async () => {
    const dir = shortDir();
    await listen(path.join(dir, 'default'));
    await listen(path.join(dir, 'hestia-dev'));
    writeFileSync(path.join(dir, 'plainfile'), '');
    const opts = { dir, uid: process.getuid!(), ownSocket: 'hestia-dev' };
    expect(await listServers(opts)).toEqual([{ name: 'default', socketPath: path.join(dir, 'default') }]);
    expect(await listServers({ ...opts, uid: process.getuid!() + 1 })).toEqual([]);
    expect(await resolveServer('default', opts)).toEqual({ name: 'default', socketPath: path.join(dir, 'default') });
    for (const name of ['hestia-dev', 'plainfile', '../default', '..', 'missing']) expect(await resolveServer(name, opts)).toBeNull();
  });
});

const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; } })();

describe.skipIf(!hasTmux)('on a real, throwaway tmux server', () => {
  it('finds a user\'s pane running a CLI, and not a Hestia session on the same server', async () => {
    const dir = shortDir();
    const socket = path.join(dir, 'default');
    const tmux = (...args: string[]) => execFileSync('tmux', ['-S', socket, '-f', '/dev/null', ...args], { encoding: 'utf8', env: { ...process.env, TMUX: '', TMUX_PANE: '' } });
    cleanups.push(() => { try { tmux('kill-server'); } catch { /* gone */ } });
    tmux('new-session', '-d', '-s', 'work', '-c', dir, 'exec -a claude /bin/sleep 30');
    tmux('new-session', '-d', '-s', 'hestia-dev-83e2834b-39e6-4220-ab4c-24f949521947', 'exec -a claude /bin/sleep 30');
    // The socket this test made, and nobody else's.
    expect(tmux('display-message', '-p', '#{socket_path}').trim()).toContain(dir.replace(/^\/tmp/, ''));
    const platform = createHostPlatform();
    const deps: ScanDeps = {
      run: runExternalTmux,
      servers: () => listServers({ dir, uid: process.getuid!(), ownSocket: 'hestia-dev' }),
      processes: () => platform.processes.list(),
      paneCommand: (reported, panePid) => platform.processes.paneCommand(reported, panePid),
      drivers: runtimeDrivers,
      profiles: async () => [],
      sessions: async () => [],
      projects: async () => [],
      permissionMode: async () => null,
      ownTmuxNames: async () => new Set(),
    };
    // Until the panes' processes have started under their names.
    const panes = await vi.waitFor(async () => {
      const found = await scanAll(deps);
      expect(found[0]?.pane.kind).toBe('claude');
      return found;
    }, { timeout: 3_000, interval: 20 });
    expect(panes.map((pane) => [pane.pane.tmuxSession, pane.pane.kind])).toEqual([['work', 'claude']]);
    // No launch option to look under: it says so rather than guess.
    expect(panes[0]!.pane.adopt).toEqual({ ok: false, code: 'adopt_profile_unknown' });
  });
});
