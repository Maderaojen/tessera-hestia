import { lstat, readdir, readFile, rename, utimes } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import { z } from 'zod';
import {
  HOST_PEER_FILE_MAX_BYTES, HOST_PEER_FILE_ROUTE, HOST_PEER_MANIFEST_ROUTE, HOST_PEER_SCOPE, HOST_PEER_SCOPES_MAX, HOST_PEER_SHARE_ROUTE, HOST_PEER_STATUS_ROUTE,
  type HostPeerManifest, type HostPeerSourceError,
} from '../../contract/hostPeers.js';
import { hostId } from '../../contract/hosts.js';
import type { ModulePeerRequest } from '../../module-host/types.js';
import { INSTALL_ID } from './sources.js';
import { HOST_PEERS_TUNING } from './tuning.js';

// Reading another host (docs/specs/host-peers.md 第二層): its status when
// it is added, and every pass its manifest and the files new or changed
// since (size or time), into the read-only copy the backend reads:
//
//   <peersDir>/<its install id>/peer.json
//   <peersDir>/<its install id>/dialogue/<its archive's paths>
//
// Named by its install id, not by any name, so renaming either host
// doesn't start another copy. A file gone over there stays here: the
// copy only grows. Each file is written whole (a temporary file, then
// renamed), peer.json last, so a pass cut short leaves the copy readable.
// Every request has its timeout and its size limit; one source failing
// leaves the others alone (the caller reads them one after another).

type Code = HostPeerSourceError['code'];
export type PeerFailure = { ok: false; code: Code };

/** What a pass needs from outside: `fetch` (the global one; a test hands its own). */
/** Who a host said it is, and the shares it gave the token for. */
export type CheckedPeer = { ok: true; name: string; installId: string; scopes: string[] };
export type PullDeps = { fetch: typeof fetch; peersDir: string; now: () => number };

const statusSchema = z.object({
  v: z.literal(1), name: z.string().min(1), installId: z.string().regex(INSTALL_ID).optional(),
  peer: z.object({ scopes: z.array(z.string().regex(HOST_PEER_SCOPE)).max(HOST_PEER_SCOPES_MAX).optional() }).optional(),
});

const manifestSchema = z.object({
  v: z.literal(1),
  name: z.string().min(1),
  installId: z.string().regex(INSTALL_ID),
  at: z.number(),
  projects: z.array(z.object({
    id: z.string().min(1), name: z.string(), path: z.string().nullable(), remote: z.string().nullable(), deletedAt: z.string().optional(),
  })),
  folders: z.record(z.string(), z.object({ projectId: z.string().optional(), cwd: z.string().optional() })),
  files: z.array(z.object({ path: z.string().min(1), size: z.number().int().nonnegative(), mtimeMs: z.number() })),
});

/** How an answer that isn't a 200 is told: the code the source's record gets. */
async function failureOf(response: Response): Promise<Code> {
  const body = await response.json().catch(() => null) as { code?: unknown } | null;
  const code = typeof body?.code === 'string' ? body.code : null;
  if (code === 'host_peer_scope_missing' || code === 'host_peer_share_unknown') return code;
  if (response.status === 401) return code === 'host_peer_token_invalid' ? 'host_peer_token_refused' : 'host_peer_outdated';
  if (response.status === 403) return code === 'remote_control_off' ? 'host_peer_remote_off' : 'host_peer_token_refused';
  if (response.status === 404 || response.status === 405) return 'host_peer_outdated';
  return response.status >= 500 ? 'host_peer_unreachable' : 'host_peer_bad_answer';
}

/** One GET to the other host with the token; its body (at most `maxBytes`), or why not. */
async function get(deps: Pick<PullDeps, 'fetch'>, base: string, route: string, token: string, maxBytes: number): Promise<{ ok: true; body: Buffer } | PeerFailure> {
  let response: Response;
  try {
    response = await deps.fetch(`${base}/api${route}`, {
      headers: { authorization: `Bearer ${token}`, 'user-agent': 'hestia-host-peers' },
      signal: AbortSignal.timeout(HOST_PEERS_TUNING.requestTimeoutMs),
      redirect: 'error',
    });
  } catch {
    return { ok: false, code: 'host_peer_unreachable' };
  }
  if (!response.ok) return { ok: false, code: await failureOf(response) };
  const length = Number(response.headers.get('content-length') ?? NaN);
  if (Number.isFinite(length) && length > maxBytes) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, code: 'host_peer_bad_answer' };
  }
  try {
    const body = Buffer.from(await response.arrayBuffer());
    return body.length > maxBytes ? { ok: false, code: 'host_peer_bad_answer' } : { ok: true, body };
  } catch {
    return { ok: false, code: 'host_peer_unreachable' };
  }
}

async function getJson<T>(deps: PullDeps, base: string, route: string, token: string, maxBytes: number, schema: z.ZodType<T>): Promise<{ ok: true; value: T } | PeerFailure> {
  const got = await get(deps, base, route, token, maxBytes);
  if (!got.ok) return got;
  let value: unknown;
  try { value = JSON.parse(got.body.toString('utf8')); } catch { return { ok: false, code: 'host_peer_bad_answer' }; }
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, code: 'host_peer_bad_answer' };
}

/** One question to a module's share on the host at `base` (ModuleHost.peers.read): its JSON as it came, for the asker to check. */
export async function readShare(deps: Pick<PullDeps, 'fetch'>, base: string, token: string, request: ModulePeerRequest): Promise<{ ok: true; body: unknown } | PeerFailure> {
  const query = new URLSearchParams(request.query ?? {}).toString();
  const got = await get(deps, base, `${HOST_PEER_SHARE_ROUTE}/${encodeURIComponent(request.share)}/${encodeURIComponent(request.what)}${query ? `?${query}` : ''}`, token, request.maxBytes);
  if (!got.ok) return got;
  try { return { ok: true, body: JSON.parse(got.body.toString('utf8')) }; } catch { return { ok: false, code: 'host_peer_bad_answer' }; }
}

/**
 * Whether the host at `base` takes `token`, and who it is: asked when a
 * source is added. A host without the second layer (no install id in its
 * status) is `host_peer_outdated`.
 */
export async function checkPeer(deps: PullDeps, base: string, token: string): Promise<CheckedPeer | PeerFailure> {
  const status = await getJson(deps, base, HOST_PEER_STATUS_ROUTE, token, 64 * 1024, statusSchema);
  if (!status.ok) return status;
  if (!status.value.installId) return { ok: false, code: 'host_peer_outdated' };
  return { ok: true, name: status.value.name, installId: status.value.installId, scopes: status.value.peer?.scopes ?? [] };
}

/** A path from the manifest as segments under the copy, or null when it is not one the archive could hold. */
export function safeArchivePath(relative: string): string[] | null {
  if (relative.includes('\0') || relative.includes('\\')) return null;
  const parts = relative.split('/');
  if (parts.length > 4 || parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))) return null;
  const name = parts[parts.length - 1]!;
  return (name.endsWith('.jsonl') && name.length > 6) || (name.endsWith('.recap.json') && name.length > 11) ? parts : null;
}

const sameTime = (a: number, b: number) => Math.floor(a / 1000) === Math.floor(b / 1000);

async function unchanged(file: string, remote: { size: number; mtimeMs: number }): Promise<boolean> {
  try {
    const stat = await lstat(file);
    return stat.isFile() && stat.size === remote.size && sameTime(stat.mtimeMs, remote.mtimeMs);
  } catch {
    return false;
  }
}

/**
 * The copy's folder for an install: `<peersDir>/<installId>`. A copy made
 * by hand before (docs/specs/peer-dialogue.md 第 1 步: a folder named after
 * the host, its peer.json without an install id) of the same host is taken
 * over — renamed — so its files aren't copied twice.
 */
export async function copyFolderFor(peersDir: string, installId: string, hostName: string): Promise<string> {
  const target = path.join(peersDir, installId);
  if (await lstat(target).then(() => true, () => false)) return target;
  let entries: string[] = [];
  try { entries = (await readdir(peersDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch { /* none yet */ }
  for (const name of entries) {
    if (INSTALL_ID.test(name)) continue;
    let peer: { installId?: unknown; peer?: unknown } | null = null;
    try { peer = JSON.parse(await readFile(path.join(peersDir, name, 'peer.json'), 'utf8')); } catch { continue; }
    if (!peer || peer.installId !== undefined) continue;
    const named = typeof peer.peer === 'string' ? peer.peer : name;
    if (hostId(named) !== hostId(hostName) && hostId(name) !== hostId(hostName)) continue;
    try {
      await rename(path.join(peersDir, name), target);
      console.log(`[host-peers] host_peer_copy_adopted: ${name} → ${installId}`);
    } catch (error) {
      console.warn(`[host-peers] host_peer_copy_adopt_failed: ${name} (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    }
    break;
  }
  return target;
}

export type PullSource = { url: string; token: string; label: string; installId: string };

/**
 * One pass over one source: its manifest, then each file new or changed
 * (at most filesPerPass; `more` when some were left for the next), then
 * peer.json. How many files it brought, or the first problem that stopped
 * it (files already written stay).
 */
export async function pullSource(deps: PullDeps, source: PullSource): Promise<{ ok: true; files: number; more: boolean } | PeerFailure> {
  const got = await getJson(deps, source.url, HOST_PEER_MANIFEST_ROUTE, source.token, HOST_PEERS_TUNING.manifestMaxBytes, manifestSchema);
  if (!got.ok) return got;
  const manifest: HostPeerManifest = got.value;
  // The token is the one the app paired, the install it named: another
  // backend answering at that address now isn't written into this copy.
  if (manifest.installId !== source.installId) return { ok: false, code: 'host_peer_bad_answer' };

  const folder = await copyFolderFor(deps.peersDir, source.installId, manifest.name);
  const root = path.join(folder, 'dialogue');
  let brought = 0;
  let more = false;
  for (const file of manifest.files) {
    if (brought >= HOST_PEERS_TUNING.filesPerPass) { more = true; break; }
    const parts = safeArchivePath(file.path);
    if (!parts || file.size > HOST_PEER_FILE_MAX_BYTES) continue;
    const local = path.join(root, ...parts);
    if (await unchanged(local, file)) continue;
    const body = await get(deps, source.url, `${HOST_PEER_FILE_ROUTE}?path=${encodeURIComponent(file.path)}`, source.token, HOST_PEER_FILE_MAX_BYTES);
    if (!body.ok) {
      // Gone over there since the manifest: the next pass knows.
      if (body.code === 'host_peer_outdated') continue;
      return body;
    }
    try {
      await writeFileAtomic(local, body.body, { mode: 0o600 });
      // The other host's time, so the next pass sees it unchanged; only
      // when these are the bytes the manifest meant (else it is read again).
      if (body.body.length === file.size) await utimes(local, new Date(), new Date(file.mtimeMs));
    } catch (error) {
      console.warn(`[host-peers] host_peer_write_failed: ${local} (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
      return { ok: false, code: 'host_peer_write_failed' };
    }
    brought += 1;
  }

  const peer = {
    v: 1, peer: source.installId, installId: source.installId, label: source.label, name: manifest.name, url: source.url,
    pulledAt: new Date(deps.now()).toISOString(), projects: manifest.projects, folders: manifest.folders,
  };
  try {
    await writeFileAtomic(path.join(folder, 'peer.json'), `${JSON.stringify(peer, null, 2)}\n`, { mode: 0o600 });
  } catch (error) {
    console.warn(`[host-peers] host_peer_write_failed: ${folder}/peer.json (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    return { ok: false, code: 'host_peer_write_failed' };
  }
  return { ok: true, files: brought, more };
}
