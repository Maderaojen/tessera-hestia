import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// The SSH listener (經 SSH 轉送的請求): a
// second loopback port the backend listens on, the only one a device key's
// authorized_keys line lets it forward to. sshd connects to the API from
// loopback with no forwarding headers, so a request through it looks
// exactly like one from this computer; which port it arrived on is the one
// thing that tells them apart. A connection accepted by the listener
// marked here is 'ssh' (remote-control/access.ts reachedBy) and never
// "this computer" (auth/index.ts isLocalRequest): not for the remote control
// gate, a local-only account, the local tool token, or the login lockout.
// The connection object itself is remembered, not its port number, so
// nothing has to agree on which port that was.

const overSsh = new WeakSet<object>();
let listeningOn: number | null = null;

/** Marks every connection `server` accepts as one that came through an SSH forward. */
export function markSshForwardServer(server: Server): Server {
  server.on('connection', (socket) => overSsh.add(socket));
  server.on('listening', () => { listeningOn = (server.address() as AddressInfo).port; });
  server.on('close', () => { listeningOn = null; });
  return server;
}

/** The port the SSH listener listens on now; null before it does, or when it couldn't (the port taken). */
export function sshForwardListening(): number | null {
  return listeningOn;
}

/** Whether a request arrived on the SSH listener. */
export function cameOverSsh(req: { socket: object }): boolean {
  return overSsh.has(req.socket);
}

/**
 * The SSH listener's port for an install on `port`: 10000 above it (dev
 * 4792 → 14792, production 4791 → 14791, a test account's 4801 → 14801),
 * or 10000 below where that doesn't fit. A fixed rule, so each install's
 * pair never meets another's on the same machine.
 */
export function sshForwardPortFor(port: number): number {
  return port + 10000 <= 65535 ? port + 10000 : port - 10000;
}

/**
 * The SSH listener's port for an install on `port` with `setting`
 * (HESTIA_SSH_FORWARD_PORT): that port when it is one (1–65535, not `port`
 * itself), for a host that keeps its ports in a block of its own; the fixed
 * rule's when it is blank. One that isn't a port is said in the log
 * (ssh_forward_port_invalid) and the rule's used, so the API still starts.
 */
export function sshForwardPortFrom(setting: string | undefined, port: number, warn: (message: string) => void = console.warn): number {
  const text = setting?.trim() ?? '';
  if (text === '') return sshForwardPortFor(port);
  const chosen = /^\d+$/.test(text) ? Number(text) : NaN;
  if (Number.isInteger(chosen) && chosen >= 1 && chosen <= 65535 && chosen !== port) return chosen;
  const fallback = sshForwardPortFor(port);
  warn(`[ssh-access] ssh_forward_port_invalid: HESTIA_SSH_FORWARD_PORT=${JSON.stringify(text)} is not a port other than PORT ${port}; using ${fallback}`);
  return fallback;
}
