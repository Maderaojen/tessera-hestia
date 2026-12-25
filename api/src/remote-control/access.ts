// Which way a request came in, and the setting's file (remote-control.json).
//
// The backend listens on loopback only (main.ts refuses any other HOST),
// so every other device arrives through a relay on this machine:
// - SSH: a connection on the SSH listener (ssh-forward/listener.ts), the port
//   a device key's line forwards to — a phone or Mac through its SSH way.
//   Decided by the connection alone, before any header: through it, nothing
//   is relayed. Treated like the tailnet: in only while remote control is
//   on (2026-11-17; the user: 「關閉遠端就是不管從任何方法進來，都不能碰觸到
//   hestia 的後端」).
// - this computer: a direct loopback connection with no forwarding
//   headers (auth/index.ts isLocalRequest) — the browser here, the hestia
//   command, and an app that still forwards to the API's own port (before
//   its line moved to the SSH listener: it can't be told from this
//   computer, so the gate (gate.ts) also looks at the login's scope).
// - the tailnet: `tailscale serve` is Go's httputil.ReverseProxy, which
//   puts the address it saw *last* in X-Forwarded-For (anything before it
//   is the caller's own; auth/index.ts loginSource relies on the same). That
//   address is a tailnet one: Tailscale gives its devices addresses from
//   100.64.0.0/10 and fd7a:115c:a1e0::/48 only (Tailscale's documented
//   address ranges). Not the Host header: Funnel answers to the same
//   *.ts.net name, from the public internet; not the Tailscale-User-*
//   identity headers: Tailscale leaves them out for tagged devices.
// - anything else relayed (Funnel, a reverse proxy of one's own): never.
//   A request Funnel relayed carries Tailscale-Funnel-Request; with it, the
//   request is 'other' whatever its last hop reads as (FUNNEL_HEADER).
//   (The gate turns 'other' away with 403.)
import net from 'node:net';
import type { IncomingHttpHeaders } from 'node:http';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import { isLocalRequest } from '../auth/index.js';
import { cameOverSsh } from '../ssh-forward/listener.js';
import { REMOTE_CONTROL_VERSION, type ReachedBy } from '../contract/remoteControl.js';

export type { ReachedBy };

export type RemoteControl = { on: boolean };

type RequestLike = { socket: { remoteAddress?: string | undefined }; headers: IncomingHttpHeaders };

const TAILNET = new net.BlockList();
TAILNET.addSubnet('100.64.0.0', 10, 'ipv4');
TAILNET.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

/** Whether `address` is one Tailscale gives a device on a tailnet. */
export function isTailnetAddress(address: string): boolean {
  const plain = address.trim().replace(/^\[(.*)\]$/, '$1').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  const family = net.isIP(plain);
  if (!family) return false;
  return TAILNET.check(plain, family === 4 ? 'ipv4' : 'ipv6');
}

const FUNNEL_HEADER = 'tailscale-funnel-request';

export function reachedBy(req: RequestLike): ReachedBy {
  if (cameOverSsh(req)) return 'ssh';
  if (req.headers[FUNNEL_HEADER] !== undefined) return 'other';
  if (isLocalRequest(req)) return 'thisComputer';
  const address = req.socket.remoteAddress ?? '';
  const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  if (!loopback) return 'other';
  const forwarded = req.headers['x-forwarded-for'];
  const lastHop = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded)?.split(',').pop()?.trim() ?? '';
  return isTailnetAddress(lastHop) ? 'tailnet' : 'other';
}

/** Whether a request that came in this way gets in at all, before its login is looked at. */
export function wayAllowed(control: RemoteControl, way: ReachedBy): boolean {
  if (way === 'thisComputer') return true;
  // One switch for every other device (the remote control page has no per-way setting).
  if (way === 'tailnet' || way === 'ssh') return control.on;
  return false;
}

/** The file's setting; null when it can't be read as one. */
export function parseRemoteControl(text: string): RemoteControl | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const record = data as Record<string, unknown>;
  if (record.version !== REMOTE_CONTROL_VERSION || typeof record.on !== 'boolean') return null;
  return { on: record.on };
}

/** What the file says: its setting, 'missing' when there is none yet, off when it can't be read (said in the log). */
export async function readRemoteControlFile(file: string, warn: (message: string) => void = console.warn): Promise<RemoteControl | 'missing'> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    warn(`[remote-control] remote_control_unreadable: ${file}: ${(error as Error).message}; off`);
    return { on: false };
  }
  const parsed = parseRemoteControl(text);
  if (!parsed) {
    warn(`[remote-control] remote_control_invalid: ${file} is not a version ${REMOTE_CONTROL_VERSION} setting; off`);
    return { on: false };
  }
  return parsed;
}

export function remoteControlFileText(control: RemoteControl): string {
  return `${JSON.stringify({ version: REMOTE_CONTROL_VERSION, on: control.on }, null, 2)}\n`;
}

/** Writes `control` to `file` whole (a temporary file renamed over it), readable by this user only. */
export function writeRemoteControlFile(file: string, control: RemoteControl): Promise<void> {
  return writeFileAtomic(file, remoteControlFileText(control), { mode: 0o600 });
}
