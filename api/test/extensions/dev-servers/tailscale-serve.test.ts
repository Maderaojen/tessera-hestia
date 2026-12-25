import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pickHttpsPort, shareTarget, SHARE_PORT_RANGE } from '../../../src/extensions/dev-servers/share.js';
import {
  sameTarget, serveArgs, serveOffArgs, shareUrl, tailnetStatus, tailscaleServe, TailscaleServeError,
} from '../../../src/extensions/dev-servers/tailscale-serve.js';
import { parseServeStatus, parseTailscaleStatus } from '../../../src/host-platform/tailscale.js';

// The adapter over Tailscale's CLI,
// checked on real output: `tailscale serve status --json` and
// `tailscale status --json` (read by host-platform/tailscale.ts) of
// Tailscale 1.104.1 on macOS 26 (2026-11-11), host and tailnet names
// scrubbed, status.json cut to the fields read (its peers left out). A new Tailscale whose output reads
// differently fails here first (docs/reference/host-platform-caveats.md
// all.tailscale.serve-cli-json).

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/tailscale/1.104.1');
const sample = (name: string): unknown => JSON.parse(readFileSync(path.join(fixtures, name), 'utf8'));

describe('status --json (1.104.1)', () => {
  const running = sample('status.json') as Record<string, unknown>;
  it('running with HTTPS certificates is ready, under the certificate name', () => {
    expect(tailnetStatus(parseTailscaleStatus(running))).toEqual({ state: 'ready', certDomain: 'host-a.tail0000.ts.net' });
  });

  it('stopped, unreadable, or without HTTPS, is not', () => {
    expect(tailnetStatus(parseTailscaleStatus({ ...running, BackendState: 'Stopped' }))).toMatchObject({ state: 'unavailable', reason: 'not_running' });
    expect(tailnetStatus(null)).toMatchObject({ state: 'unavailable', reason: 'not_running' });
    expect(tailnetStatus(parseTailscaleStatus({ ...running, CertDomains: null }))).toMatchObject({ state: 'unavailable', reason: 'no_https' });
  });
});

describe('the commands', () => {
  it('serve in the background on one HTTPS port; off removes that port only', () => {
    expect(serveArgs(5173, 'http://127.0.0.1:5173')).toEqual(['serve', '--bg', '--yes', '--https=5173', 'http://127.0.0.1:5173']);
    expect(serveOffArgs(5173)).toEqual(['serve', '--yes', '--https=5173', 'off']);
    expect(shareUrl('h.ts.net', 443)).toBe('https://h.ts.net/');
    expect(shareUrl('h.ts.net', 5173)).toBe('https://h.ts.net:5173/');
    expect(sameTarget('http://127.0.0.1:5173', 'http://127.0.0.1:5173/')).toBe(true);
    expect(sameTarget('http://127.0.0.1:5174', 'http://127.0.0.1:5173')).toBe(false);
    expect(sameTarget(null, 'http://127.0.0.1:5173')).toBe(false);
  });

  it('runs the CLI it is handed, with its socket flags first', async () => {
    const calls: string[][] = [];
    let statusAsked = 0;
    const serve = tailscaleServe({
      cli: async () => ['/home/u/.local/bin/tailscale', '--socket=/run/ts.sock'],
      status: async () => { statusAsked += 1; return parseTailscaleStatus(sample('status.json')); },
      served: async () => parseServeStatus(sample('serve-status.json')),
      run: async (file, args) => {
        calls.push([file, ...args]);
        return '';
      },
    });
    expect((await serve.status()).state).toBe('ready');
    await serve.status();
    expect(statusAsked).toBe(1);
    expect(await serve.mappings()).toHaveLength(11);
    await serve.serve(8900, 'http://127.0.0.1:3000');
    await serve.off(8900);
    expect(calls).toEqual([
      ['/home/u/.local/bin/tailscale', '--socket=/run/ts.sock', 'serve', '--bg', '--yes', '--https=8900', 'http://127.0.0.1:3000'],
      ['/home/u/.local/bin/tailscale', '--socket=/run/ts.sock', 'serve', '--yes', '--https=8900', 'off'],
    ]);
  });

  it('no Tailscale: unavailable, not installed; a refusal is the share failing', async () => {
    const none = tailscaleServe({ cli: async () => null, status: async () => null, served: async () => null, run: async () => '' });
    expect(await none.status()).toMatchObject({ state: 'unavailable', reason: 'not_installed' });
    await expect(none.serve(8900, 'http://127.0.0.1:1')).rejects.toMatchObject({ code: 'tailnet_unavailable' });
    const refusing = tailscaleServe({ cli: async () => ['tailscale'], status: async () => null, served: async () => null, run: async () => { throw new Error('Command failed: serve config denied'); } });
    await expect(refusing.serve(8900, 'http://127.0.0.1:1')).rejects.toBeInstanceOf(TailscaleServeError);
    await expect(refusing.serve(8900, 'http://127.0.0.1:1')).rejects.toMatchObject({ code: 'tailnet_share_failed' });
    expect(await refusing.status()).toMatchObject({ state: 'unavailable', reason: 'not_running' });
    await expect(none.mappings()).rejects.toMatchObject({ code: 'tailnet_unavailable' });
    await expect(refusing.mappings()).rejects.toMatchObject({ code: 'tailnet_share_failed' });
  });
});

describe('what a share serves', () => {
  it('the IPv4 loopback entry, http or a self-signed https; never a port that is not HTTP', () => {
    expect(shareTarget([{ port: 5173, address: '::1', exposure: 'loopback' }, { port: 5173, address: '127.0.0.1', exposure: 'loopback' }], ['http', 'http']))
      .toEqual({ port: 5173, target: 'http://127.0.0.1:5173', loopbackOnly: true });
    expect(shareTarget([{ port: 8443, address: '::1', exposure: 'loopback' }], ['https'])).toEqual({ port: 8443, target: 'https+insecure://[::1]:8443', loopbackOnly: true });
    expect(shareTarget([{ port: 8000, address: '*', exposure: 'all' }], ['http'])).toEqual({ port: 8000, target: 'http://127.0.0.1:8000', loopbackOnly: false });
    expect(shareTarget([{ port: 6379, address: '127.0.0.1', exposure: 'loopback' }], [null])).toBeNull();
  });

  it('its own port number when only this machine reaches it and serve has nothing there; else the range', () => {
    expect(pickHttpsPort(5173, new Set([8443]))).toBe(5173);
    expect(pickHttpsPort(5173, new Set([5173]))).toBe(SHARE_PORT_RANGE.first);
    expect(pickHttpsPort(8000, new Set(), false)).toBe(SHARE_PORT_RANGE.first);
    expect(pickHttpsPort(80, new Set([SHARE_PORT_RANGE.first]))).toBe(SHARE_PORT_RANGE.first + 1);
    const full = new Set(Array.from({ length: SHARE_PORT_RANGE.last - SHARE_PORT_RANGE.first + 1 }, (_, index) => SHARE_PORT_RANGE.first + index));
    expect(pickHttpsPort(80, full)).toBeNull();
  });
});
