import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classify, exposureOf, isKnownService, sessionOrigin } from '../../../src/extensions/dev-servers/classify.js';
import { KNOWN_SERVICES, knownServiceOf } from '../../../src/extensions/dev-servers/known-services.js';
import { parseLsofListening, parseSsListening } from '../../../src/host-platform/listening.js';
import type { ProcessEntry } from '../../../src/module-host/types.js';

// The tiers, on the real listening
// samples (test/fixtures/listening/) with a made-up process table.

const fixture = (name: string) => readFileSync(new URL(`../../fixtures/listening/${name}`, import.meta.url), 'utf8');
const proc = (pid: number, ppid: number, comm: string, args = comm): ProcessEntry => ({ pid, ppid, comm, args });

describe('exposure', () => {
  it('loopback, every address, or one', () => {
    expect(exposureOf('127.0.0.1', null)).toBe('loopback');
    expect(exposureOf('::1', null)).toBe('loopback');
    expect(exposureOf('0.0.0.0', 'lo')).toBe('loopback');
    expect(exposureOf('*', null)).toBe('all');
    expect(exposureOf('::', null)).toBe('all');
    expect(exposureOf('0.0.0.0', null)).toBe('all');
    expect(exposureOf('100.64.0.3', null)).toBe('address');
  });
});

describe('which session a process descends from', () => {
  const table = new Map([
    proc(100, 1, 'tmux'), proc(200, 100, 'zsh'), proc(300, 200, 'claude'), proc(400, 300, 'zsh'), proc(500, 400, 'node', 'node node_modules/.bin/vite'),
    proc(600, 200, 'node', 'node server.js'), proc(700, 1, 'node', 'node orphan.js'),
  ].map((entry) => [entry.pid, entry]));
  const panes = new Map([[200, 'session-a']]);
  const ai = new Set(['claude', 'codex']);

  it('an agent\'s server: the session and the agent between them', () => {
    expect(sessionOrigin(500, table, panes, ai)).toEqual({ sessionId: 'session-a', agent: 'claude' });
  });
  it('the shell\'s own: no agent', () => {
    expect(sessionOrigin(600, table, panes, ai)).toEqual({ sessionId: 'session-a', agent: null });
  });
  it('a process left to init, or not in the table: none', () => {
    expect(sessionOrigin(700, table, panes, ai)).toBeNull();
    expect(sessionOrigin(999, table, panes, ai)).toBeNull();
  });
  it('a loop in a broken table ends', () => {
    expect(sessionOrigin(5, new Map([[5, proc(5, 6, 'a')], [6, proc(6, 5, 'b')]]), panes, ai)).toBeNull();
  });
});

describe('the tiers on the macOS sample', () => {
  const sockets = parseLsofListening(fixture('darwin-lsof-4.91.txt'));
  // The sample's real parents (R), a Hestia session's pane at 23086 (the codex
  // CLI's parent) and 99770 (a node server's), the backend at 75367 on 4792.
  const processes: ProcessEntry[] = [
    proc(23086, 23000, 'zsh'), proc(31091, 23086, 'codex'),
    proc(99770, 99000, 'zsh'), proc(99773, 99770, 'node', 'node /work/app/node_modules/.bin/vite'),
    proc(648, 1, 'ControlCenter'), proc(634, 1, 'rapportd'), proc(853, 1, 'ARDAgent'), proc(73234, 1, 'adb'),
  ];
  const result = classify({
    sockets, processes, panes: new Map([[23086, 's1'], [99770, 's2']]), self: { pid: 75367, port: 4792 }, uid: 501, aiNames: ['claude', 'codex'],
  });

  it('tier 1 is the node server under a session; the CLI itself and this backend are hidden', () => {
    expect(result.session.map((entry) => [entry.listener.pid, entry.origin.sessionId])).toEqual([[99773, 's2']]);
    expect(result.candidates.some((listener) => [31091, 75367, 81675].includes(listener.pid))).toBe(false);
    expect(result.hidden.known).toBe(3);
  });

  it('the leftovers grouped by process, IPv4 and IPv6 of one port once each', () => {
    const control = result.candidates.find((listener) => listener.pid === 648)!;
    expect(control.ports).toEqual([
      { port: 5000, address: '*', exposure: 'all' },
      { port: 7000, address: '*', exposure: 'all' },
    ]);
    expect(result.candidates.filter((listener) => isKnownService(listener)).map((listener) => listener.program).sort()).toEqual(['ARDAgent', 'ControlCenter', 'adb', 'node', 'rapportd']);
  });
});

describe('the tiers on the Linux sample', () => {
  const result = classify({
    sockets: parseSsListening(fixture('linux-ss-iproute2-6.1.0.txt')), processes: [], panes: new Map(), self: { pid: 1200415, port: 4792 }, uid: 1000, aiNames: ['codex'],
  });
  it('root\'s and other users\' sockets are hidden as foreign, one per address and port', () => {
    // 28 sockets have no process; 17 have one, of which tailscaled and adb are the user's own.
    expect(result.hidden.foreign).toBe(26);
    expect(result.candidates.map((listener) => listener.program)).toContain('tailscaled');
    expect(result.candidates.filter((listener) => isKnownService(listener)).map((listener) => listener.program).sort()).toEqual(['adb', 'node', 'tailscaled']);
  });
});

describe('the known services table', () => {
  it('matches by program, by port, or by both', () => {
    expect(knownServiceOf('ControlCenter', [7000])?.id).toBe('macos-airplay');
    expect(knownServiceOf('node', [4791])?.id).toBe('hestia');
    expect(knownServiceOf('adb', [5037])?.id).toBe('android-adb');
    expect(knownServiceOf('adb', [6000])).toBeNull();
    expect(knownServiceOf('node', [5173])).toBeNull();
    expect(knownServiceOf(null, [5173])).toBeNull();
  });
  it('every row says what it matches', () => {
    for (const row of KNOWN_SERVICES) expect(row.programs?.length || row.ports?.length).toBeTruthy();
  });
});
