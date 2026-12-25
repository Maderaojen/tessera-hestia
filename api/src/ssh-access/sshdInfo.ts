// What `hestia ssh-authorize` needs to know about this machine's sshd: its port, whether it answers and is new
// enough for expiry-time, whether it reads ~/.ssh/authorized_keys at all,
// its host key fingerprints, and the addresses a phone might reach it at.
// Each piece reads files or the network through a small function, so the
// tests give them their own.
import { readdir, readFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { TailscaleStatus } from '../host-platform/types.js';
import { fingerprintOf } from './authorizedKeys.js';

/** The first OpenSSH with authorized_keys' expiry-time (release notes of 7.7, 2018). */
export const EXPIRY_TIME_SINCE = [7, 7] as const;

/** The first OpenSSH with authorized_keys' permitlisten (release notes of 7.8, 2018); an older one refuses a key line carrying it. */
export const PERMIT_LISTEN_SINCE = [7, 8] as const;

/** sshd_config's keyword lines, Include expanded (relative paths from /etc/ssh, `*` in the last part), Match blocks left out. */
export async function readSshdConfig(file: string, read = (p: string) => readFile(p, 'utf8'), depth = 0): Promise<[string, string][] | null> {
  let text: string;
  try {
    text = await read(file);
  } catch {
    return null;
  }
  const entries: [string, string][] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(\S+?)(?:\s*=\s*|\s+)(.*)$/.exec(line);
    if (!match) continue;
    const keyword = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    // A Match block applies to some connections only; the global settings are what count here.
    if (keyword === 'match') break;
    if (keyword === 'include' && depth < 4) {
      for (const pattern of value.split(/\s+/)) {
        const absolute = path.isAbsolute(pattern) ? pattern : path.join(path.dirname(file), pattern);
        for (const each of await expand(absolute)) {
          entries.push(...((await readSshdConfig(each, read, depth + 1)) ?? []));
        }
      }
      continue;
    }
    entries.push([keyword, value]);
  }
  return entries;
}

async function expand(pattern: string): Promise<string[]> {
  const base = path.basename(pattern);
  if (!base.includes('*')) return [pattern];
  const dir = path.dirname(pattern);
  const re = new RegExp(`^${base.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  const names = await readdir(dir).catch(() => [] as string[]);
  return names.filter((name) => re.test(name)).sort().map((name) => path.join(dir, name));
}

/** sshd takes the first value it sees for a keyword. */
export function firstValue(entries: [string, string][], keyword: string): string | null {
  return entries.find(([k]) => k === keyword)?.[1] ?? null;
}

/** The port sshd listens on: sshd_config's first Port, else 22. */
export function sshdPort(entries: [string, string][] | null): number {
  const value = entries && firstValue(entries, 'port');
  const port = value ? Number(value.split(/\s+/)[0]) : NaN;
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 22;
}

/**
 * Whether sshd reads `<home>/.ssh/authorized_keys` for `username`: true with
 * no AuthorizedKeysFile (the default lists it), or when one of the files it
 * lists is that one (%h, %u, %% and ~ expanded; relative to the home).
 */
export function readsDefaultFile(entries: [string, string][] | null, home: string, username: string): boolean {
  const value = entries && firstValue(entries, 'authorizedkeysfile');
  if (!value) return true;
  const wanted = path.join(home, '.ssh', 'authorized_keys');
  return value.split(/\s+/).some((token) => {
    const expanded = token.replace(/%%|%h|%u|%U/g, (m) => (m === '%%' ? '%' : m === '%h' ? home : m === '%u' ? username : String(process.getuid?.() ?? ''))).replace(/^~(?=\/|$)/, home);
    return path.resolve(home, expanded) === wanted;
  });
}

export type SshdBanner = { kind: 'banner'; text: string } | { kind: 'refused' } | { kind: 'silent' };

/** The identification line sshd sends first, read from 127.0.0.1:port. */
export function readSshdBanner(port: number, timeoutMs = 3000): Promise<SshdBanner> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let buffer = '';
    const done = (result: SshdBanner) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => done({ kind: 'silent' }), timeoutMs);
    socket.setEncoding('latin1');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      // Lines before the SSH- one are allowed (RFC 4253 §4.2).
      const line = buffer.split(/\r?\n/).find((each) => each.startsWith('SSH-'));
      if (line !== undefined && /\r?\n/.test(buffer.slice(buffer.indexOf(line)))) done({ kind: 'banner', text: line.trim() });
      else if (buffer.length > 4096) done({ kind: 'silent' });
    });
    socket.on('error', (error: NodeJS.ErrnoException) => done(error.code === 'ECONNREFUSED' ? { kind: 'refused' } : { kind: 'silent' }));
    socket.on('close', () => done({ kind: 'silent' }));
  });
}

/** The OpenSSH version in a banner (`SSH-2.0-OpenSSH_9.6p1 Ubuntu-3`); null for another server. */
export function openSshVersion(banner: string): [number, number] | null {
  const match = /^SSH-2\.0-OpenSSH_(\d+)\.(\d+)/.exec(banner);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

export function supportsExpiryTime(version: [number, number]): boolean {
  return version[0] > EXPIRY_TIME_SINCE[0] || (version[0] === EXPIRY_TIME_SINCE[0] && version[1] >= EXPIRY_TIME_SINCE[1]);
}

/** Whether the sshd that sent this banner reads permitlisten; false for anything not known to (not OpenSSH, older, no banner). */
export function supportsPermitListen(banner: SshdBanner): boolean {
  const version = banner.kind === 'banner' ? openSshVersion(banner.text) : null;
  return version !== null && (version[0] > PERMIT_LISTEN_SINCE[0] || (version[0] === PERMIT_LISTEN_SINCE[0] && version[1] >= PERMIT_LISTEN_SINCE[1]));
}

/**
 * The SHA256 fingerprints of the host's ed25519 and ECDSA keys (readable by
 * everyone). Not RSA: the iOS app can't use an RSA host key.
 */
export async function hostKeyFingerprints(dir: string, read = (p: string) => readFile(p, 'utf8')): Promise<string[]> {
  const fingerprints: string[] = [];
  for (const name of ['ssh_host_ed25519_key.pub', 'ssh_host_ecdsa_key.pub']) {
    const text = await read(path.join(dir, name)).catch(() => null);
    const base64 = text?.trim().split(/\s+/)[1];
    if (base64 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64)) fingerprints.push(fingerprintOf(Buffer.from(base64, 'base64')));
  }
  return fingerprints;
}

/** This machine's Tailscale DNS name and 100.x address, when there are any. */
export function tailscaleAddresses(status: TailscaleStatus | null): string[] {
  if (!status) return [];
  return [...(status.dnsName ? [status.dnsName] : []), ...status.ipv4];
}

// Interfaces a phone on the same network can't be reached through: containers
// and VMs (docker0, br-…, veth…, virbr…, vmnet…), VPNs and overlays (utun,
// tailscale0, tun/tap, wg, zt) and Apple's peer-to-peer links (awdl, llw).
// Tailscale's own addresses come from Tailscale, not from here.
const VIRTUAL_INTERFACE = /^(?:docker|br-|veth|virbr|vmnet|vboxnet|utun|tailscale|tun|tap|wg|zt|bridge|awdl|llw|anpi|cni|flannel|kube|lxc|lxd|podman)/i;

/** 100.64.0.0/10 (shared address space, Tailscale's) and 169.254.0.0/16 (link-local): no way in from the LAN. */
function lanReachable(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  if (a === 169 && b === 254) return false;
  return !(a === 100 && b! >= 64 && b! <= 127);
}

/**
 * The machine's own addresses on the local network: each non-loopback IPv4
 * address of a real interface, then the host name (a .local name answers on
 * Apple devices; a bare one only where the network's DNS knows it).
 */
export function localAddresses(hostname = os.hostname(), interfaces = os.networkInterfaces()): string[] {
  const ips = Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL_INTERFACE.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((each) => each.family === 'IPv4' && !each.internal && lanReachable(each.address))
    .map((each) => each.address);
  return [...ips, hostname].filter((each, index, all) => each && all.indexOf(each) === index);
}

/**
 * The addresses an SSH link offers, when none were named: the first local
 * one and Tailscale's name first (a device at home without Tailscale, one
 * on the tailnet), then the rest of each. Both kinds, never one instead of
 * the other: the SSH road is for devices without Tailscale
 * (docs/internal/architecture/maps/hestia-connect-flow.json, host-connect).
 */
export function offeredAddresses(local: string[], tailnet: string[], max: number): string[] {
  const order = [local[0], tailnet[0], ...local.slice(1), ...tailnet.slice(1)];
  return order.filter((each, index): each is string => !!each && order.indexOf(each) === index).slice(0, max);
}

/** A host key as a device pins it: its type, its wire format in base64, its fingerprint. */
export type HostPublicKey = { algorithm: string; publicKey: string; fingerprint: string };

/** The host keys hostKeyFingerprints reads (ed25519, then ECDSA), whole: a device that gets them over its login pins one without asking. */
export async function hostPublicKeys(dir: string, read = (p: string) => readFile(p, 'utf8')): Promise<HostPublicKey[]> {
  const keys: HostPublicKey[] = [];
  for (const name of ['ssh_host_ed25519_key.pub', 'ssh_host_ecdsa_key.pub']) {
    const [algorithm, base64] = (await read(path.join(dir, name)).catch(() => '')).trim().split(/\s+/);
    if (algorithm && base64 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      keys.push({ algorithm, publicKey: base64, fingerprint: fingerprintOf(Buffer.from(base64, 'base64')) });
    }
  }
  return keys;
}

/**
 * Whether sshd lets a password in (docs/plans/connect-tightening.md 第 4
 * 階段: said, never changed). `sshd -T`'s answer when there is one (it
 * often needs root), else sshd_config's global lines with OpenSSH's own
 * defaults for what they leave out: PasswordAuthentication yes,
 * KbdInteractiveAuthentication yes (ChallengeResponseAuthentication before
 * 8.7), UsePAM no; keyboard-interactive asks for the password through PAM.
 * Null when neither can be read: nothing is guessed.
 */
export function passwordLogin(entries: [string, string][] | null): boolean | null {
  if (!entries) return null;
  const on = (keyword: string, fallback: boolean) => {
    const value = firstValue(entries, keyword)?.toLowerCase();
    return value === undefined ? fallback : value === 'yes';
  };
  const kbd = firstValue(entries, 'kbdinteractiveauthentication') !== null
    ? on('kbdinteractiveauthentication', true)
    : on('challengeresponseauthentication', true);
  return on('passwordauthentication', true) || (kbd && on('usepam', false));
}

/** `sshd -T`'s lines as sshd_config entries; null when it didn't run (its output not one). */
export function sshdTestEntries(output: string | null): [string, string][] | null {
  if (!output) return null;
  const entries = output.split('\n').flatMap((line) => {
    const match = /^(\S+)\s+(.*)$/.exec(line.trim());
    return match ? [[match[1]!.toLowerCase(), match[2]!.trim()] as [string, string]] : [];
  });
  return entries.some(([keyword]) => keyword === 'passwordauthentication') ? entries : null;
}
