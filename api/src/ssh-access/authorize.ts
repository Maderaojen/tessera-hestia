// Letting a device's SSH key into this account by a QR code
// (ADR 0040 decision 4): the part shared by
// `hestia ssh-authorize`／`hestia connect` (cli/sshAuthorize.ts, which adds
// the terminal: the question, the lines, Ctrl-C) and 讓新裝置登入 over SSH
// (device-invite/sshInvite.ts, which answers for a device the owner already
// confirmed; docs/specs/connect-simplify.md phase 4). Nothing here writes
// text for a person: problems are codes with their values (SshProblem),
// what happens is told as events (AuthorizeEvent), and each caller says
// them its own way (ssh-access/problemText.ts for the words).
//
// The device can only reach this machine over SSH, and its key isn't
// allowed in yet. So a one-time ed25519 key is made and allowed in for a
// few minutes, with a line that can only forward to a listener opened on
// 127.0.0.1 (not to Hestia's API); the QR code carries that key's seed, an
// HMAC secret, the host key fingerprints and where to connect. The app
// connects with the one-time key, posts its own public key signed with the
// secret, `confirm` is asked, and only then is the real, restricted line
// written. The one-time line is removed however the run ends. The answer
// carries a pairing code, so the app logs in to this install in the same go.
import { createHmac, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  sshAuthorizeMacInput,
  type SshAuthorizeErrorCode,
  type SshAuthorizeLink,
  type SshAuthorizeResponse,
  type SshEndpoint,
} from '../contract/sshAuthorize.js';
import { APP_WEBVIEW_ORIGINS } from '../config.js';
import type { TailscaleStatus } from '../host-platform/types.js';
import {
  addOneTimeLine,
  authorizeKey,
  checkSshDir,
  KeyFileError,
  oneTimeComment,
  oneTimeLine,
  parsePublicKey,
  readKeyFile,
  removeOneTimeLine,
  safeComment,
  type KeyFileErrorCode,
  type KeyFiles,
  type PublicKey,
} from './authorizedKeys.js';
import {
  hostKeyFingerprints,
  offeredAddresses,
  openSshVersion,
  readsDefaultFile,
  readSshdConfig,
  sshdPort,
  supportsExpiryTime,
  supportsPermitListen,
  tailscaleAddresses,
  type SshdBanner,
} from './sshdInfo.js';

// The addresses the QR code carries: those found (the machine's own on the
// local network and Tailscale's, both), or more when the person names them.
const MAX_ADDRESSES = 4;
const MAX_GIVEN_ADDRESSES = 8;
const MAX_BODY = 16 * 1024;
const MAX_LABEL = 256;
const MAX_PUBLIC_KEY = 8192;

/** This machine as authorizing sees it: the account, its sshd, its addresses (hostSshDeps.ts gives the real ones). */
export type SshHostDeps = {
  uid: number;
  username: string;
  home: string;
  files: KeyFiles;
  /** This install's API port and command name, and the scheme its app opens. */
  hestiaPort: number;
  /**
   * The SSH listener's port (ssh-forward/listener.ts), the one device keys
   * forward to; null while it doesn't listen. Lines are written for both
   * it and hestiaPort until the device has moved (forwardMove.ts).
   */
  forwardPort: () => number | null;
  /**
   * The port the SSH listener is set to, whether it listens now or not
   * (config.ts SSH_FORWARD_PORT): what a device taken back loses besides
   * hestiaPort. Absent: the fixed rule's (sshForwardPortFor).
   */
  listenerPort?: number;
  commandName: string;
  scheme: string;
  /** sshd not answering may be macOS's Remote Login being off (host-platform's sshd). */
  remoteLoginSetting: boolean;
  sshdConfigPath: string;
  hostKeyDir: string;
  now: () => Date;
  banner: (port: number) => Promise<SshdBanner>;
  tailscaleStatus: () => Promise<TailscaleStatus | null>;
  localAddresses: () => string[];
  /** The way in from outside saved with `hestia connect --outside` (outsideAddress.ts); null: none. */
  outsideAddress: () => Promise<SshEndpoint | null>;
};

/** The ports a device's line is written for: the API's own (for an app that hasn't moved) and the SSH listener's, while it listens. */
export function devicePorts(deps: Pick<SshHostDeps, 'hestiaPort' | 'forwardPort'>): number[] {
  const forward = deps.forwardPort();
  return forward === null ? [deps.hestiaPort] : [deps.hestiaPort, forward];
}

/** What went on during a session, for whoever runs it to tell (the terminal) or not. */
export type AuthorizeEvent =
  /** A request passed its checks; `confirm` is asked next. */
  | { kind: 'received'; label: string }
  /** `confirm` said no (or was stopped): nothing was added. */
  | { kind: 'declined' }
  /** The key is in (or already was): authorizedKeys.ts's outcome. */
  | { kind: 'authorized'; outcome: Awaited<ReturnType<typeof authorizeKey>>; fingerprint: string }
  /** The key is in, but no pairing code came. */
  | { kind: 'no_pairing_code' }
  /** Writing the key failed (a KeyFileError, or anything else). */
  | { kind: 'write_failed'; error: unknown }
  /** The one-time line (ending in `comment`) couldn't be removed. */
  | { kind: 'cleanup_failed'; comment: string; error: unknown };

/** Who answers and how a session is told about: the caller's own. */
export type AuthorizeDeps = SshHostDeps & {
  /** Whether there is someone to ask (a terminal; device-invite answers for the owner). */
  interactive: boolean;
  /** Whether to let the device that sent `received`'s key in; false when `signal` aborts. */
  confirm: (signal: AbortSignal) => Promise<boolean>;
  /** Told what happens; nothing when absent. */
  report?: (event: AuthorizeEvent) => void;
  /** A pairing code from this install's API; null when it can't give one. */
  issuePairingCode: () => Promise<string | null>;
  /** Calls `cleanup` on Ctrl-C and the like; returns how to stop listening. */
  onInterrupt: (cleanup: () => void) => () => void;
  /** Where the listener listens; the tests' own. Default 127.0.0.1:0. */
  listen?: { host: string; port: number };
};

/**
 * Why no QR code can be offered, as a code with what its words need
 * (problemText.ts says it). The codes are contract/deviceInvite.ts's
 * DeviceInviteSshProblemCode too.
 */
export type SshProblem =
  | { code: 'needs_terminal' }
  | { code: 'root' }
  | { code: 'other_keys_file'; path: string }
  | { code: 'sshd_unreachable'; port: number; remoteLoginSetting: boolean }
  | { code: 'sshd_too_old'; banner: string }
  | { code: 'no_host_keys'; dir: string }
  | { code: 'no_address' }
  | { code: 'key_file'; file: KeyFileErrorCode; path: string; chmod: string | null };

/** A key file's refusal as a problem. */
export function keyFileProblem(error: KeyFileError): SshProblem {
  return { code: 'key_file', file: error.code, path: error.path, chmod: error.chmod ?? null };
}

/** CORS for the app's WebView origins (config.ts APP_WEBVIEW_ORIGINS); nothing for a request without an Origin. */
function cors(req: http.IncomingMessage): Record<string, string> {
  const origin = req.headers.origin;
  return origin && APP_WEBVIEW_ORIGINS.includes(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
}

/** Whether a key may be added for this account at all: never root's, and only where sshd reads ~/.ssh/authorized_keys. */
export async function accountProblem(deps: SshHostDeps): Promise<{ config: [string, string][] | null } | { problem: SshProblem }> {
  // The key goes to whoever runs Hestia, never to root's account.
  if (deps.uid === 0) return { problem: { code: 'root' } };
  const config = await readSshdConfig(deps.sshdConfigPath);
  if (!readsDefaultFile(config, deps.home, deps.username)) return { problem: { code: 'other_keys_file', path: deps.sshdConfigPath } };
  return { config };
}

async function addresses(options: { addresses: string[] }, deps: SshHostDeps): Promise<string[]> {
  if (options.addresses.length > 0) return options.addresses.slice(0, MAX_GIVEN_ADDRESSES);
  const tailnet = tailscaleAddresses(await deps.tailscaleStatus().catch(() => null));
  return offeredAddresses(deps.localAddresses(), tailnet, MAX_ADDRESSES);
}

/** The one-time ed25519 key: its 32-byte seed and its public key's base64 wire encoding. */
function oneTimeKey(): { seed: Buffer; publicBase64: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  const name = Buffer.from('ssh-ed25519');
  const blob = Buffer.alloc(4 + name.length + 4 + raw.length);
  blob.writeUInt32BE(name.length, 0);
  name.copy(blob, 4);
  blob.writeUInt32BE(raw.length, 4 + name.length);
  raw.copy(blob, 8 + name.length);
  return { seed, publicBase64: blob.toString('base64') };
}

/** The request's mac, checked in constant time. */
export function macMatches(secret: Buffer, publicKey: string, label: string, mac: string): boolean {
  const expected = createHmac('sha256', secret).update(sshAuthorizeMacInput(publicKey, label), 'utf8').digest();
  const given = /^[A-Za-z0-9_-]{43}$/.test(mac) ? Buffer.from(mac, 'base64url') : Buffer.alloc(0);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** What the app posts to the listener, checked: the key and its label, or why it's refused. */
export type AuthorizeRequest =
  | { ok: true; key: PublicKey; label: string }
  | { ok: false; status: number; code: SshAuthorizeErrorCode };

/**
 * The checks on the app's request, before anyone is asked anything: JSON
 * of the right shape and size, the mac made with this run's secret, a key
 * type this accepts. The label comes back safe to write as a comment.
 */
export function checkAuthorizeRequest(text: string, secret: Buffer): AuthorizeRequest {
  let body: { publicKey?: unknown; label?: unknown; mac?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return { ok: false, status: 400, code: 'bad_request' };
  }
  if (typeof body?.publicKey !== 'string' || typeof body.label !== 'string' || typeof body.mac !== 'string'
    || body.label.length > MAX_LABEL || body.publicKey.length > MAX_PUBLIC_KEY) {
    return { ok: false, status: 400, code: 'bad_request' };
  }
  if (!macMatches(secret, body.publicKey, body.label, body.mac)) return { ok: false, status: 403, code: 'bad_mac' };
  const key = parsePublicKey(body.publicKey);
  if (!key) return { ok: false, status: 400, code: 'key_unsupported' };
  return { ok: true, key, label: safeComment(body.label) };
}

/** Everything a QR code needs, checked before one is shown: sshd answering and new enough, host keys, where to reach it, a writable key file. */
export type SshReady = {
  sshPort: number;
  fingerprints: string[];
  /** Where sshd is on sshPort. */
  addresses: string[];
  /** Ways in on another port (the saved one from outside, a device's own): tried first. */
  addressesWithPort: SshEndpoint[];
  /** Whether this sshd reads permitlisten: the lines written carry authorizedKeys.ts NO_LISTEN. */
  noListen: boolean;
};

/**
 * The checks before a QR code (ssh-authorize's errors; for hestia connect,
 * the reason it has no SSH fallback). `maxAddresses` keeps a combined QR
 * code small enough for a terminal.
 */
export async function sshPreflight(
  options: { addresses: string[]; sshPort: number | null },
  deps: SshHostDeps & { interactive: boolean },
  maxAddresses?: number,
): Promise<{ ok: true; ready: SshReady } | { ok: false; problem: SshProblem }> {
  const no = (problem: SshProblem) => ({ ok: false as const, problem });
  if (!deps.interactive) return no({ code: 'needs_terminal' });
  const account = await accountProblem(deps);
  if ('problem' in account) return no(account.problem);
  const sshPort = options.sshPort ?? sshdPort(account.config);
  const banner = await deps.banner(sshPort);
  if (banner.kind !== 'banner') return no({ code: 'sshd_unreachable', port: sshPort, remoteLoginSetting: deps.remoteLoginSetting });
  const version = openSshVersion(banner.text);
  if (!version || !supportsExpiryTime(version)) return no({ code: 'sshd_too_old', banner: banner.text });
  const fingerprints = await hostKeyFingerprints(deps.hostKeyDir);
  if (fingerprints.length === 0) return no({ code: 'no_host_keys', dir: deps.hostKeyDir });
  const outside = await deps.outsideAddress().catch(() => null);
  const { addresses: reach, addressesWithPort } = withOutside(await addresses(options, deps), outside, sshPort, maxAddresses);
  // A link always has an address on sshd's own port (an older app reads only those).
  if (reach.length === 0) return no({ code: 'no_address' });
  // A file the run would stop at is said now, before a QR code is shown.
  try {
    await checkSshDir(deps.files);
    await readKeyFile(deps.files);
  } catch (error) {
    if (error instanceof KeyFileError) return no(keyFileProblem(error));
    throw error;
  }
  return { ok: true, ready: { sshPort, fingerprints, addresses: reach, addressesWithPort, noListen: supportsPermitListen(banner) } };
}

/**
 * The saved way in from outside goes first: among the addresses when it is
 * on sshd's own port, else on its own with its port. `max` counts both, so
 * a terminal's QR code stays small; the outside one is never the one cut.
 */
export function withOutside(found: string[], outside: SshEndpoint | null, sshPort: number, max = Infinity): { addresses: string[]; addressesWithPort: SshEndpoint[] } {
  if (!outside) return { addresses: found.slice(0, max), addressesWithPort: [] };
  if (outside.port === sshPort) {
    const all = [outside.host, ...found.filter((each) => each.toLowerCase() !== outside.host.toLowerCase())];
    return { addresses: all.slice(0, Math.max(1, max)), addressesWithPort: [] };
  }
  return { addresses: found.slice(0, Math.max(0, max - 1)), addressesWithPort: [outside] };
}

/** How an authorize session ended. `closed`: its owner ended it (hestia connect, once the phone came in by the URL). */
export type AuthorizeResult =
  | { kind: 'done'; pairingCode: string | null }
  | { kind: 'declined' | 'expired' | 'interrupted' | 'error' | 'closed' };

export type AuthorizeSession = {
  /** What goes in the QR code. */
  link: SshAuthorizeLink;
  finished: Promise<AuthorizeResult>;
  /** Ends it (if it hasn't ended) as `closed`. */
  close: () => void;
  /** Closes the listener, forgets the secret and removes the one-time line; always await it. */
  cleanup: () => Promise<void>;
};

/**
 * One QR code's worth of authorizing: the one-time key and its line, the
 * listener, the question, the real line written and a pairing code.
 * Ends by itself after `timeoutS` while nobody has asked (a person
 * answering the question isn't cut off). `received` is called when a
 * request passes its checks, before the question.
 */
export async function openAuthorizeSession(
  ready: SshReady,
  timeoutS: number,
  deps: AuthorizeDeps,
  events: { received?: () => void } = {},
): Promise<AuthorizeSession | { problem: SshProblem }> {
  const report = deps.report ?? (() => {});
  const { seed, publicBase64 } = oneTimeKey();
  const secret = randomBytes(32);
  const comment = oneTimeComment();
  const forwardPort = deps.forwardPort();
  const started = deps.now();
  const expires = new Date(started.getTime() + timeoutS * 1000);

  // How the run ends: settled once, by the app's request, the timeout, Ctrl-C or close().
  let settle!: (result: AuthorizeResult) => void;
  const finished = new Promise<AuthorizeResult>((resolve) => { settle = resolve; });
  let state: 'waiting' | 'confirming' | 'over' = 'waiting';
  const end = (result: AuthorizeResult) => {
    if (state === 'over' && result.kind !== 'done' && result.kind !== 'declined' && result.kind !== 'error') return;
    state = 'over';
    settle(result);
  };
  const abort = new AbortController();

  const respond = (res: http.ServerResponse, status: number, body: SshAuthorizeResponse) => {
    res.writeHead(status, { ...cors(res.req), 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify(body));
  };
  const refuse = (res: http.ServerResponse, status: number, code: SshAuthorizeErrorCode) => respond(res, status, { ok: false, code });

  const server = http.createServer((req, res) => {
    // The app's WebView fetches from its own origin; a page in a browser on this machine is turned away.
    const origin = req.headers.origin;
    if (origin !== undefined && !APP_WEBVIEW_ORIGINS.includes(origin)) return refuse(res, 403, 'bad_request');
    if (req.method === 'OPTIONS' && req.url === '/') {
      res.writeHead(204, { ...cors(req), 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
      return res.end();
    }
    if (req.method !== 'POST' || req.url !== '/') return refuse(res, 404, 'bad_request');
    if (state !== 'waiting') return refuse(res, 409, 'busy');
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) req.destroy();
      else chunks.push(chunk);
    });
    req.on('end', () => void handle(req, res, Buffer.concat(chunks).toString('utf8')));
  });

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse, text: string) => {
    if (state !== 'waiting') return refuse(res, 409, 'busy');
    const request = checkAuthorizeRequest(text, secret);
    if (!request.ok) return refuse(res, request.status, request.code);
    const { key, label } = request;
    // The first request that passes is the one; any other is turned away from here on.
    state = 'confirming';
    events.received?.();
    // The app giving up (its connection gone) ends the question too.
    const gone = () => abort.abort();
    res.on('close', gone);
    report({ kind: 'received', label });
    const yes = await deps.confirm(abort.signal);
    if (!yes || abort.signal.aborted) {
      res.off('close', gone);
      if (!res.writableEnded) refuse(res, 200, 'declined');
      report({ kind: 'declined' });
      return end({ kind: abort.signal.aborted ? 'interrupted' : 'declined' });
    }
    try {
      const outcome = await authorizeKey(deps.files, key, devicePorts(deps), label, deps.now(), { line: { noListen: ready.noListen } });
      report({ kind: 'authorized', outcome, fingerprint: key.fingerprint });
      const pairingCode = await deps.issuePairingCode().catch(() => null);
      if (pairingCode === null) report({ kind: 'no_pairing_code' });
      respond(res, 200, {
        ok: true,
        result: outcome.result,
        pairingCode,
        port: deps.hestiaPort,
        ...(forwardPort !== null ? { forwardPort } : {}),
        name: deps.commandName,
        ...(outcome.result === 'present_unrestricted' || outcome.result === 'present_other' ? { suggestedLine: outcome.suggested } : {}),
      });
      end({ kind: 'done', pairingCode });
    } catch (error) {
      refuse(res, 500, 'write_failed');
      report({ kind: 'write_failed', error });
      end({ kind: 'error' });
    }
  };

  const where = deps.listen ?? { host: '127.0.0.1', port: 0 };
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(where.port, where.host, () => resolve());
  });
  const listenerPort = (server.address() as AddressInfo).port;
  const stopInterrupt = deps.onInterrupt(() => {
    abort.abort();
    if (state !== 'over') end({ kind: 'interrupted' });
  });
  // Only while waiting: a person answering the question isn't cut off.
  const timer = setTimeout(() => {
    if (state === 'waiting') end({ kind: 'expired' });
  }, timeoutS * 1000);
  let added = false;
  const cleanup = async () => {
    clearTimeout(timer);
    stopInterrupt();
    abort.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    secret.fill(0);
    if (added) {
      added = false;
      await removeOneTimeLine(deps.files, comment, deps.now()).catch((error: unknown) => {
        report({ kind: 'cleanup_failed', comment, error });
      });
    }
  };
  try {
    await addOneTimeLine(deps.files, oneTimeLine(publicBase64, listenerPort, expires, comment, { noListen: ready.noListen }), started);
    added = true;
  } catch (error) {
    seed.fill(0);
    await cleanup();
    if (error instanceof KeyFileError) return { problem: keyFileProblem(error) };
    throw error;
  }
  const link: SshAuthorizeLink = {
    version: 1,
    username: deps.username,
    addresses: ready.addresses,
    sshPort: ready.sshPort,
    ...(ready.addressesWithPort.length > 0 ? { addressesWithPort: ready.addressesWithPort } : {}),
    hostKeyFingerprints: ready.fingerprints,
    ed25519Seed: seed.toString('base64url'),
    listenerPort,
    secret: secret.toString('base64url'),
    commandName: deps.commandName,
    hestiaPort: deps.hestiaPort,
    ...(forwardPort !== null ? { forwardPort } : {}),
  };
  seed.fill(0);
  return {
    link,
    finished,
    close: () => {
      abort.abort();
      if (state === 'waiting' || state === 'confirming') end({ kind: 'closed' });
    },
    cleanup,
  };
}
