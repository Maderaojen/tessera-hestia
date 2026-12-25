import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  darwinListening, linuxListening, parseLsofCwds, parseLsofListening, parsePsStartTimes, parseSsListening, splitAddress,
} from '../src/host-platform/listening.js';

// Who listens on which port (host-platform/listening.ts), against outputs
// captured from real machines (test/fixtures/listening/): lsof 4.91 on
// macOS 26.7.1 (`lsof -nP -iTCP -sTCP:LISTEN -F pcuRtn`, the second file
// a node server on ::1, 0.0.0.0 and the dual-stack default) and ss from
// iproute2-6.1.0 on Ubuntu 24.04 (`ss -ltnpHe`), 2026-11-11. Only private
// names and a LAN address in the ss sample were replaced. A new version
// of either program that changes its output fails here first.

const fixture = (name: string) => readFileSync(new URL(`./fixtures/listening/${name}`, import.meta.url), 'utf8');

describe('addresses', () => {
  it('takes brackets and an interface off, and refuses what is not an address and port', () => {
    expect(splitAddress('[::1]:5173')).toEqual({ address: '::1', interface: null, port: 5173 });
    expect(splitAddress('127.0.0.53%lo:53')).toEqual({ address: '127.0.0.53', interface: 'lo', port: 53 });
    expect(splitAddress('0.0.0.0%lo:63707')).toEqual({ address: '0.0.0.0', interface: 'lo', port: 63707 });
    expect(splitAddress('*:3000')).toEqual({ address: '*', interface: null, port: 3000 });
    expect(splitAddress('*:*')).toBeNull();
    expect(splitAddress('127.0.0.1:0')).toBeNull();
  });
});

describe('macOS lsof', () => {
  it('reads every listening descriptor of the real sample, with its process, uid and address', () => {
    const sockets = parseLsofListening(fixture('darwin-lsof-4.91.txt'));
    expect(sockets.length).toBe(24);
    expect(sockets.filter((socket) => socket.pid === 648)).toEqual([
      { pid: 648, command: 'ControlCenter', uid: 501, address: '*', interface: null, port: 7000 },
      { pid: 648, command: 'ControlCenter', uid: 501, address: '*', interface: null, port: 7000 },
      { pid: 648, command: 'ControlCenter', uid: 501, address: '*', interface: null, port: 5000 },
      { pid: 648, command: 'ControlCenter', uid: 501, address: '*', interface: null, port: 5000 },
    ]);
    expect(sockets.filter((socket) => socket.pid === 8513).map((socket) => socket.port)).toEqual([51043, 6768]);
    expect(sockets.find((socket) => socket.port === 4792)).toEqual({ pid: 75367, command: 'node', uid: 501, address: '127.0.0.1', interface: null, port: 4792 });
    expect(sockets.every((socket) => socket.pid !== null && socket.uid === 501)).toBe(true);
  });

  it('reads IPv6 loopback, every IPv4 address and the dual-stack default', () => {
    expect(parseLsofListening(fixture('darwin-lsof-4.91-ipv6.txt'))).toEqual([
      { pid: 77389, command: 'node', uid: 501, address: '*', interface: null, port: 47813 },
      { pid: 77389, command: 'node', uid: 501, address: '::1', interface: null, port: 47811 },
      { pid: 77389, command: 'node', uid: 501, address: '*', interface: null, port: 47812 },
    ]);
  });

  it('reads the start times (C locale) and the folders', () => {
    const times = parsePsStartTimes('77389 Wed Nov 11 10:24:43 2026    \n    1 Tue Oct 20 07:55:32 2026\ngarbage\n');
    expect(times.get(77389)).toBe(new Date(2026, 10, 11, 10, 24, 43).toISOString());
    expect(times.get(1)).toBe(new Date(2026, 9, 20, 7, 55, 32).toISOString());
    expect(times.size).toBe(2);
    expect(parseLsofCwds('p77372\nfcwd\nn/tmp/a b\np77389\nfcwd\nn/Users/me/app\n')).toEqual(new Map([[77372, '/tmp/a b'], [77389, '/Users/me/app']]));
  });

  it('runs lsof and ps the way the parsers expect, and reads no listener as none', async () => {
    const calls: string[][] = [];
    const listening = darwinListening(async (file, args) => {
      calls.push([file, ...args]);
      if (file === 'ps') return '42 Wed Nov 11 10:24:43 2026\n';
      if (args.includes('cwd')) return 'p42\nfcwd\nn/work/app\n';
      throw Object.assign(new Error('exit 1'), { code: 1, stderr: '' });
    });
    expect(await listening.list()).toEqual([]);
    const details = await listening.details([42, 42, 1, -3]);
    expect(details.get(42)).toEqual({ pid: 42, startedAt: new Date(2026, 10, 11, 10, 24, 43).toISOString(), cwd: '/work/app' });
    expect(details.size).toBe(1);
    expect(calls).toContainEqual(['lsof', '-nP', '-w', '-iTCP', '-sTCP:LISTEN', '-F', 'pcuRtn']);
    expect(calls).toContainEqual(['ps', '-o', 'pid=,lstart=', '-p', '42']);
  });
});

describe('Linux ss', () => {
  it('reads every socket of the real sample: the user\'s with their process, the others with only a uid (root left out)', () => {
    const sockets = parseSsListening(fixture('linux-ss-iproute2-6.1.0.txt'));
    expect(sockets.length).toBe(43);
    expect(sockets.find((socket) => socket.port === 5173)).toEqual({ pid: 1951941, command: 'node', uid: 1000, address: '127.0.0.1', interface: null, port: 5173 });
    expect(sockets.find((socket) => socket.port === 4792)).toMatchObject({ pid: 1200415, command: 'MainThread', uid: 1000 });
    // root's sshd: no process, no uid printed.
    expect(sockets.find((socket) => socket.port === 22 && socket.address === '0.0.0.0')).toEqual({ pid: null, command: null, uid: 0, address: '0.0.0.0', interface: null, port: 22 });
    expect(sockets.find((socket) => socket.port === 19938)).toMatchObject({ pid: null, uid: 984 });
    expect(sockets.find((socket) => socket.port === 53)).toMatchObject({ address: '127.0.0.53', interface: 'lo' });
    expect(sockets.find((socket) => socket.port === 63707)).toMatchObject({ address: '0.0.0.0', interface: 'lo', command: 'tailscaled' });
    expect(sockets.find((socket) => socket.port === 3099)).toMatchObject({ address: '*', pid: 1201 });
    expect(sockets.find((socket) => socket.port === 22 && socket.address === '::')).toBeTruthy();
  });

  it('gives a socket shared by several processes once per process', () => {
    const line = 'LISTEN 0 511 0.0.0.0:3000 0.0.0.0:* users:(("node",pid=10,fd=20),("node",pid=11,fd=20),("node",pid=10,fd=21)) uid:1000 ino:1 sk:1 <->';
    expect(parseSsListening(line).map((socket) => socket.pid)).toEqual([10, 11]);
  });

  it('reads the folders from /proc', async () => {
    const listening = linuxListening(async () => '7 Wed Nov 11 10:24:43 2026\n', async (file) => {
      if (file === '/proc/7/cwd') return '/home/me/app';
      throw new Error('ENOENT');
    });
    expect(await listening.details([7, 8])).toEqual(new Map([
      [7, { pid: 7, startedAt: new Date(2026, 10, 11, 10, 24, 43).toISOString(), cwd: '/home/me/app' }],
      [8, { pid: 8, startedAt: null, cwd: null }],
    ]));
  });
});
