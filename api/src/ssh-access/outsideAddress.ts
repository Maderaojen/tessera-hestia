// The way in from outside (docs/plans/connect-flow.md stage 2): a name or
// IP and a port (22 unless said) that reach this machine's sshd from
// another network — a router's forwarded port, a DDNS name. The machine
// can't find it out itself, so the person says it once
// (`hestia connect --outside HOST[:PORT]`) and every QR code and link
// carries it from then on: hestia connect, ssh-authorize, 讓新裝置登入.
// One file per install, in its state folder; `off` removes it.

import { writeFileAtomic } from '@maderaojen/json-file-store';
import { readFile, rm } from 'node:fs/promises';
import { readEndpoint, type SshEndpoint } from '../contract/sshAuthorize.js';

const VERSION = 1;
const DEFAULT_PORT = 22;

/** What the person typed: `host`, `host:port` or `[v6]:port`; null when it isn't one. */
export function parseOutsideAddress(text: string): SshEndpoint | null {
  const trimmed = text.trim().replace(/^ssh:\/\//i, '').replace(/\/+$/, '');
  if (!trimmed) return null;
  const withPort = /:\d+$/.test(trimmed) && (!trimmed.includes('::') || trimmed.startsWith('[')) ? trimmed : null;
  if (withPort) return readEndpoint(withPort);
  const bare = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  return readEndpoint(bare.includes(':') ? `[${bare}]:${DEFAULT_PORT}` : `${bare}:${DEFAULT_PORT}`);
}

/** The saved way in, or null (none, or a file this can't read: said nowhere, the QR code goes on without it). */
export async function readOutsideAddress(file: string): Promise<SshEndpoint | null> {
  try {
    const saved = JSON.parse(await readFile(file, 'utf8')) as { version?: unknown; host?: unknown; port?: unknown };
    if (saved.version !== VERSION || typeof saved.host !== 'string' || typeof saved.port !== 'number') return null;
    return readEndpoint(saved.host.includes(':') ? `[${saved.host}]:${saved.port}` : `${saved.host}:${saved.port}`);
  } catch {
    return null;
  }
}

/** Saves it (whole, through a temporary file), or removes it with null. */
export async function writeOutsideAddress(file: string, endpoint: SshEndpoint | null): Promise<void> {
  if (!endpoint) {
    await rm(file, { force: true });
    return;
  }
  await writeFileAtomic(file, `${JSON.stringify({ version: VERSION, host: endpoint.host, port: endpoint.port, savedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
}
