import net from 'node:net';
import type { DevServerPort } from '../../contract/devServers.js';

// Whether a port speaks HTTP: connect on
// this machine, send one `HEAD /` and read the first bytes. `http` when
// the answer starts "HTTP/", `https` when it is a TLS alert or handshake
// (a TLS server answering plain text), null for anything else, silence or
// a refusal. A HEAD changes nothing on a web server; nothing else is sent.
// Kept PROBE_TTL_MS per pid and port: a server doesn't change its
// protocol while it runs.

export type Scheme = 'http' | 'https';
export type Probe = (host: string, port: number) => Promise<Scheme | null>;

export const PROBE_TIMEOUT_MS = 500;
export const PROBE_TTL_MS = 60_000;

/** The address to reach a port at from this machine. */
export function probeHost(port: DevServerPort): string {
  if (port.exposure === 'address') return port.address;
  if (port.address === '::1' || port.address === '::') return '::1';
  return port.address.startsWith('127.') ? port.address : '127.0.0.1';
}

export function schemeOf(head: Buffer): Scheme | null {
  if (head.length >= 5 && head.subarray(0, 5).toString('latin1') === 'HTTP/') return 'http';
  if (head.length >= 1 && (head[0] === 0x15 || head[0] === 0x16)) return 'https';
  return null;
}

export const probeHttp: Probe = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  let settled = false;
  let head = Buffer.alloc(0);
  const finish = (scheme: Scheme | null) => {
    if (settled) return;
    settled = true;
    socket.destroy();
    resolve(scheme);
  };
  socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(schemeOf(head)));
  socket.on('connect', () => socket.write(`HEAD / HTTP/1.0\r\nHost: localhost:${port}\r\n\r\n`));
  socket.on('data', (chunk: Buffer) => {
    head = Buffer.concat([head, chunk]);
    if (head.length >= 5 || head[0] === 0x15 || head[0] === 0x16) finish(schemeOf(head));
  });
  socket.on('error', () => finish(null));
  socket.on('end', () => finish(schemeOf(head)));
});

/** A probe that asks each pid and port once per `ttlMs`. */
export function cachedProbe(probe: Probe, now: () => number = Date.now, ttlMs = PROBE_TTL_MS) {
  const kept = new Map<string, { at: number; value: Promise<Scheme | null> }>();
  return (pid: number, port: DevServerPort): Promise<Scheme | null> => {
    const key = `${pid}:${port.address}:${port.port}`;
    const hit = kept.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    for (const [other, entry] of kept) if (now() - entry.at >= ttlMs) kept.delete(other);
    const value = probe(probeHost(port), port.port).catch(() => null);
    kept.set(key, { at: now(), value });
    return value;
  };
}
