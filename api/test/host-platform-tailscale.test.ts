import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TAILSCALE_STATUS_SHARE_MS } from '../src/config.js';
import {
  darwinTailscale, linuxTailscale, MAC_APP_CLI, parseServeStatus, parseTailscaleStatus, readTailscaleServe, readTailscaleStatus, type TailscaleFiles,
} from '../src/host-platform/tailscale.js';
import type { CommandRunner } from '../src/host-platform/index.js';

// Which Tailscale the backend reads, picked as install.sh picks it
// (platform_tailscale_pick), on stand-in files and commands.

function files(present: Record<string, string>, links: Record<string, string> = {}): TailscaleFiles {
  return {
    exists: async (file) => file in present,
    read: async (file) => {
      if (!(file in present)) throw new Error('ENOENT');
      return present[file];
    },
    realpath: async (file) => links[file] ?? file,
  };
}

/** Answers `status --json` only for the CLIs (joined argv before `status`) listed. */
function runner(answering: string[]): CommandRunner {
  return async (file, args) => {
    const cli = [file, ...args.slice(0, args.indexOf('status'))].join(' ');
    if (!answering.includes(cli)) throw new Error('no answer');
    return '{}';
  };
}

// install.sh's unit, and one set up by hand the same way before it wrote a marker (pulsar's).
const MARKED = '# Written by Hestia scripts/install.sh (/opt/hestia/api/scripts/install.sh) — re-run it to change this file.\n[Unit]\n[Service]\nExecStart="/home/me/.local/bin/tailscaled" --tun=userspace-networking\n';
const BY_HAND = '[Unit]\nDescription=Tailscale (rootless, userspace networking)\n[Service]\nExecStart=/home/me/.local/bin/tailscaled --tun=userspace-networking --socket=%t/tailscale/tailscaled.sock\n';

describe('the Tailscale in use on Linux', () => {
  const home = '/home/me';
  const env = { XDG_RUNTIME_DIR: '/run/user/1000' };
  const ours = { '/home/me/.local/bin/tailscale': '', '/home/me/.config/systemd/user/tailscaled.service': MARKED };
  const oursCli = '/home/me/.local/bin/tailscale --socket=/run/user/1000/tailscale/tailscaled.sock';

  it('is the system’s when it answers', async () => {
    const found = await linuxTailscale({ run: runner(['tailscale', oursCli]), files: files(ours), home, env }).tailscale();
    expect(found).toEqual({ cli: ['tailscale'], source: 'package' });
  });

  it('else the one install.sh put in ~/.local/bin, on its own socket', async () => {
    const found = await linuxTailscale({ run: runner([oursCli]), files: files(ours), home, env }).tailscale();
    expect(found).toEqual({ cli: oursCli.split(' '), source: 'hestia' });
  });

  it('also one set up by hand the same way, running ~/.local/bin/tailscaled', async () => {
    const byHand = { ...ours, '/home/me/.config/systemd/user/tailscaled.service': BY_HAND };
    expect(await linuxTailscale({ run: runner([oursCli]), files: files(byHand), home, env }).tailscale()).toEqual({ cli: oursCli.split(' '), source: 'hestia' });
  });

  it('never a unit running another tailscaled, nor one that doesn’t answer', async () => {
    const foreign = { ...ours, '/home/me/.config/systemd/user/tailscaled.service': '[Service]\nExecStart=/usr/sbin/tailscaled\n' };
    expect(await linuxTailscale({ run: runner([oursCli]), files: files(foreign), home, env }).tailscale()).toBeNull();
    expect(await linuxTailscale({ run: runner([]), files: files(ours), home, env }).tailscale()).toBeNull();
  });
});

describe('the Tailscale in use on macOS', () => {
  it('is the app’s, through its shim on the PATH or its own CLI', async () => {
    const shim = { '/usr/local/bin/tailscale': '', [MAC_APP_CLI]: '' };
    expect(await darwinTailscale({ run: runner(['/usr/local/bin/tailscale']), files: files(shim), path: '/usr/bin:/usr/local/bin' }).tailscale())
      .toEqual({ cli: ['/usr/local/bin/tailscale'], source: 'app' });
    expect(await darwinTailscale({ run: runner([MAC_APP_CLI]), files: files({ [MAC_APP_CLI]: '' }), path: '/usr/bin' }).tailscale())
      .toEqual({ cli: [MAC_APP_CLI], source: 'app' });
  });

  it('is Homebrew’s when the one on the PATH lives in its cellar', async () => {
    const brew = { '/opt/homebrew/bin/tailscale': '' };
    const links = { '/opt/homebrew/bin/tailscale': '/opt/homebrew/Cellar/tailscale/1.104.4/bin/tailscale' };
    expect(await darwinTailscale({ run: runner(['/opt/homebrew/bin/tailscale']), files: files(brew, links), path: '/opt/homebrew/bin' }).tailscale())
      .toEqual({ cli: ['/opt/homebrew/bin/tailscale'], source: 'homebrew' });
  });

  it('is none when nothing answers', async () => {
    expect(await darwinTailscale({ run: runner([]), files: files({ [MAC_APP_CLI]: '' }), path: '' }).tailscale()).toBeNull();
  });
});

// `tailscale status --json` of Tailscale 1.104.1 on macOS 26 (2026-11-11),
// host and tailnet names scrubbed, cut to the fields read (its peers left
// out). A new Tailscale whose output reads differently fails here first
// (docs/reference/host-platform-caveats.md all.tailscale.serve-cli-json).
const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/tailscale/1.104.1');
const sample = (name: string): unknown => JSON.parse(readFileSync(path.join(fixtures, name), 'utf8'));

describe('status --json (1.104.1)', () => {
  it('reads the state, version, name, addresses and certificate names', () => {
    expect(parseTailscaleStatus(sample('status.json'))).toEqual({
      backendState: 'Running',
      version: '1.104.1',
      dnsName: 'host-a.tail0000.ts.net',
      ipv4: ['100.64.0.1'],
      ipv6: ['fd7a:115c:a1e0::1'],
      certDomains: ['host-a.tail0000.ts.net'],
    });
  });

  it('what is missing is empty, never guessed; what isn’t a status is null', () => {
    expect(parseTailscaleStatus({ BackendState: 'Stopped', CertDomains: null })).toEqual({
      backendState: 'Stopped', version: null, dnsName: null, ipv4: [], ipv6: [], certDomains: [],
    });
    expect(parseTailscaleStatus({ TailscaleIPs: ['100.64.0.2'], Self: { DNSName: '' } })).toMatchObject({ dnsName: null, ipv4: ['100.64.0.2'] });
    expect(parseTailscaleStatus(null)).toBeNull();
    expect(parseTailscaleStatus([])).toBeNull();
  });

  it('is asked of the install’s own CLI; no answer, or one not JSON, is null', async () => {
    const asked: string[][] = [];
    const run: CommandRunner = async (file, args) => {
      asked.push([file, ...args]);
      return JSON.stringify(sample('status.json'));
    };
    expect((await readTailscaleStatus(run, ['/bin/ts', '--socket=/s']))?.dnsName).toBe('host-a.tail0000.ts.net');
    expect(asked).toEqual([['/bin/ts', '--socket=/s', 'status', '--json']]);
    expect(await readTailscaleStatus(async () => 'not json', ['ts'])).toBeNull();
    expect(await readTailscaleStatus(async () => { throw new Error('gone'); }, ['ts'])).toBeNull();
  });

  it('a platform’s status is of the Tailscale it found, and null without one', async () => {
    const run: CommandRunner = async () => JSON.stringify(sample('status.json'));
    expect((await darwinTailscale({ run, files: files({ [MAC_APP_CLI]: '' }), path: '' }).tailscaleStatus())?.version).toBe('1.104.1');
    expect(await darwinTailscale({ run: runner([]), files: files({}), path: '' }).tailscaleStatus()).toBeNull();
  });
});

describe('serve status --json (1.104.1)', () => {
  it('reads every HTTPS port with its "/" proxy', () => {
    const mappings = parseServeStatus(sample('serve-status.json'));
    expect(mappings.map((entry) => entry.httpsPort)).toEqual([443, 8443, 8746, 8748, 10000, 28473, 28491, 28495, 28497, 28611, 28613]);
    expect(mappings.find((entry) => entry.httpsPort === 8443)).toEqual({ httpsPort: 8443, host: 'host-a.tail0000.ts.net', proxy: 'http://127.0.0.1:4792' });
    expect(mappings.find((entry) => entry.httpsPort === 443)?.proxy).toBe('http://127.0.0.1:8743');
  });

  it('a port served as raw TCP is taken, with no proxy; nothing served is an empty list', () => {
    expect(parseServeStatus({ TCP: { 22: { TCPForward: '127.0.0.1:22' } } })).toEqual([{ httpsPort: 22, host: '', proxy: null }]);
    expect(parseServeStatus({ TCP: { 9000: { HTTPS: true } }, Web: { 'h.ts.net:9000': { Handlers: { '/': { Path: '/tmp' } } } } }))
      .toEqual([{ httpsPort: 9000, host: 'h.ts.net', proxy: null }]);
    expect(parseServeStatus({})).toEqual([]);
    expect(parseServeStatus(null)).toEqual([]);
  });

  it('is asked of the CLI it is handed, socket flags first; null when it does not answer', async () => {
    const asked: string[][] = [];
    const run: CommandRunner = async (file, args) => {
      asked.push([file, ...args]);
      return JSON.stringify(sample('serve-status.json'));
    };
    expect(await readTailscaleServe(run, ['/bin/ts', '--socket=/s'])).toHaveLength(11);
    expect(asked).toEqual([['/bin/ts', '--socket=/s', 'serve', 'status', '--json']]);
    expect(await readTailscaleServe(async () => 'not json', ['ts'])).toBeNull();
    expect(await readTailscaleServe(async () => { throw new Error('gone'); }, ['ts'])).toBeNull();
    expect(await darwinTailscale({ run: runner([]), files: files({}), path: '' }).tailscaleServe()).toBeNull();
  });
});

// Q-T1282: every wave of readers (host status, dev servers, SSH access) ran
// `tailscale status --json` to find the CLI and again to read it, once per
// caller: 5 a minute on quasar where one does.
describe('reading the status runs tailscale as little as it can', () => {
  afterEach(() => { vi.useRealTimers(); });
  const status = JSON.stringify({ BackendState: 'Running', Version: '1.104.1' });
  /** Answers `status --json` for the CLIs listed (changeable), counting every run. */
  function counting(answering: string[]) {
    const runs: string[] = [];
    const run: CommandRunner = async (file, args) => {
      runs.push([file, ...args].join(' '));
      if (!answering.includes(file)) throw new Error('no answer');
      return status;
    };
    return { run, runs, answering };
  }

  it('finding the CLI and reading it are one status run', async () => {
    const tool = counting([MAC_APP_CLI]);
    const software = darwinTailscale({ run: tool.run, files: files({ [MAC_APP_CLI]: '' }), path: '' });
    expect((await software.tailscaleStatus())?.version).toBe('1.104.1');
    expect(tool.runs).toEqual([`${MAC_APP_CLI} status --json`]);
  });

  it('readers asking at about the same time share one run', async () => {
    const tool = counting([MAC_APP_CLI]);
    const software = darwinTailscale({ run: tool.run, files: files({ [MAC_APP_CLI]: '' }), path: '' });
    const answers = await Promise.all([software.tailscaleStatus(), software.tailscale(), software.tailscaleStatus(), software.tailscaleStatus()]);
    expect(answers[1]).toEqual({ cli: [MAC_APP_CLI], source: 'app' });
    expect(tool.runs).toEqual([`${MAC_APP_CLI} status --json`]);
    // Read again just after: still the same answer.
    await software.tailscaleStatus();
    expect(tool.runs).toHaveLength(1);
  });

  it('a CLI found is remembered: a later read runs only its status, and looks again once it stops answering', async () => {
    const shim = '/usr/local/bin/tailscale';
    const tool = counting([shim, MAC_APP_CLI]);
    const looked: string[] = [];
    const present = files({ [shim]: '', [MAC_APP_CLI]: '' });
    const watched: TailscaleFiles = { ...present, exists: async (file) => { looked.push(file); return present.exists(file); } };
    vi.useFakeTimers({ toFake: ['performance'] });
    const later = () => vi.advanceTimersByTime(TAILSCALE_STATUS_SHARE_MS + 1);
    const software = darwinTailscale({ run: tool.run, files: watched, path: '/usr/local/bin' });
    await software.tailscaleStatus();
    const lookedAtFirst = looked.length;
    later();
    await software.tailscaleStatus();
    expect(tool.runs).toEqual([`${shim} status --json`, `${shim} status --json`]);
    expect(looked).toHaveLength(lookedAtFirst);
    // The shim goes away: that read finds the app's CLI instead.
    tool.answering.splice(tool.answering.indexOf(shim), 1);
    later();
    expect((await software.tailscaleStatus())?.version).toBe('1.104.1');
    expect(await software.tailscale()).toEqual({ cli: [MAC_APP_CLI], source: 'app' });
  });

  it('on Linux too, finding and reading are one run', async () => {
    const tool = counting(['tailscale']);
    const software = linuxTailscale({ run: tool.run, files: files({}), home: '/home/me', env: {} });
    await Promise.all([software.tailscaleStatus(), software.tailscale()]);
    expect(tool.runs).toEqual(['tailscale status --json']);
  });
});
