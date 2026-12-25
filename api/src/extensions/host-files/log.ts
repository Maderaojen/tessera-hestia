import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HOST_FILES_BLOCK_REASONS, type HostFilesBlockReason, type HostFilesStats } from '../../contract/hostFiles.js';

// What the host's file reads leave behind:
// one line per refusal — the endpoint, why, the path's keyed hash and the
// first 8 characters of the login token's hash — and counts since start
// for the host status page. Never a file's contents, a path in clear, a
// token, a header or a query string. The path's hash is HMAC-SHA256 with a
// key made on this host the first time (host-files-log.key in the state
// folder): a plain SHA-256 of `~/.ssh/id_ed25519` is guessed at once; with
// the key, whoever reads the log can still match two lines of one path.

export type HostFilesEndpoint = 'list' | 'content' | 'raw' | 'download' | 'folders';

export type HostFilesLog = {
  /** A refusal: logged and counted. */
  blocked(endpoint: HostFilesEndpoint, reason: HostFilesBlockReason, target: string | null, token: string | null): void;
  /** A read answered: counted only. */
  read(endpoint: HostFilesEndpoint): void;
  /** A failure nobody expected: its error code and the path's hash, nothing else. */
  failed(endpoint: HostFilesEndpoint, code: string, target: string | null): void;
  stats(): HostFilesStats;
  /** The keyed hash of a path (16 hex characters). */
  hashPath(target: string): string;
};

const KEY_FILE = 'host-files-log.key';

function loadKey(stateDir: string): Buffer {
  const file = path.join(stateDir, KEY_FILE);
  try {
    const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
    if (key.length >= 32) return key;
  } catch { /* made below */ }
  const key = randomBytes(32);
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(file, key.toString('hex'), { mode: 0o600 });
  } catch (error) {
    // Unwritable: this run's hashes still match each other.
    console.error(`[host-files] could not keep the log key: ${(error as NodeJS.ErrnoException).code ?? 'error'}`);
  }
  return key;
}

export function tokenHash(token: string | null): string {
  return token ? createHash('sha256').update(token).digest('hex').slice(0, 8) : '-';
}

export function createHostFilesLog(options: { stateDir: string; write?: (line: string) => void; now?: () => Date }): HostFilesLog {
  let key: Buffer | null = null;
  const write = options.write ?? ((line: string) => console.warn(line));
  const since = (options.now ?? (() => new Date()))().toISOString();
  const reads = { list: 0, content: 0, raw: 0, download: 0, folders: 0 };
  const blocked = Object.fromEntries(HOST_FILES_BLOCK_REASONS.map((reason) => [reason, 0])) as Record<HostFilesBlockReason, number>;
  const hashPath = (target: string) => createHmac('sha256', key ??= loadKey(options.stateDir)).update(target).digest('hex').slice(0, 16);
  return {
    hashPath,
    blocked(endpoint, reason, target, token) {
      blocked[reason] += 1;
      write(`[host-files] blocked ${endpoint} reason=${reason} path=${target ? hashPath(target) : '-'} login=${tokenHash(token)}`);
    },
    read(endpoint) {
      reads[endpoint] += 1;
    },
    failed(endpoint, code, target) {
      write(`[host-files] failed ${endpoint} code=${code.replace(/[^A-Za-z0-9_]/g, '').slice(0, 32) || 'unknown'} path=${target ? hashPath(target) : '-'}`);
    },
    stats: () => ({ since, reads: { ...reads }, blocked: { ...blocked } }),
  };
}
