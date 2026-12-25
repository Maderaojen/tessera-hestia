import type { DevServerPort } from '../../contract/devServers.js';
import { probeHost, type Scheme } from './probe.js';

// 分享到 tailnet's choices, apart from
// running anything: which of a server's ports to serve, what Tailscale
// passes it to, and which HTTPS port the tailnet address gets.

/** Where HTTPS ports are taken from when the server's own number can't be used. */
export const SHARE_PORT_RANGE = { first: 8900, last: 8999 } as const;

/** The port a share serves and what serve passes requests to: the host's own address for it, never the network. */
export function shareTarget(ports: readonly DevServerPort[], schemes: readonly (Scheme | null)[]): { port: number; target: string; loopbackOnly: boolean } | null {
  // An IPv4 entry first: 127.0.0.1 is what every serve example uses.
  const order = ports.map((port, index) => ({ port, scheme: schemes[index] ?? null }))
    .filter((entry): entry is { port: DevServerPort; scheme: Scheme } => entry.scheme !== null)
    .sort((a, b) => Number(a.port.address.includes(':')) - Number(b.port.address.includes(':')));
  const chosen = order[0];
  if (!chosen) return null;
  const host = probeHost(chosen.port);
  const address = host.includes(':') ? `[${host}]` : host;
  // A server with a certificate of its own (self-signed, as dev servers' are): serve doesn't check it.
  const scheme = chosen.scheme === 'https' ? 'https+insecure' : 'http';
  const loopbackOnly = ports.filter((port) => port.port === chosen.port.port).every((port) => port.exposure === 'loopback');
  return { port: chosen.port.port, target: `${scheme}://${address}:${chosen.port.port}`, loopbackOnly };
}

/**
 * The HTTPS port the tailnet address gets: the server's own number when
 * it listens on this machine only and serve has nothing there
 * (https://host:5173 reads as the server it is), else the first free one
 * of SHARE_PORT_RANGE — a server the network already reaches keeps its
 * own port answering as it did, not shadowed by serve. Never below 1024
 * (80, 443 and the like are the host's). Null when none is free.
 */
export function pickHttpsPort(port: number, taken: ReadonlySet<number>, loopbackOnly = true): number | null {
  if (loopbackOnly && port >= 1024 && !taken.has(port)) return port;
  for (let candidate = SHARE_PORT_RANGE.first; candidate <= SHARE_PORT_RANGE.last; candidate += 1) {
    if (!taken.has(candidate)) return candidate;
  }
  return null;
}
