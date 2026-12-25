import { createHash, createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { IncomingHttpHeaders } from 'node:http';
import { promisify } from 'node:util';
import { SESSION_TOKEN_IDLE_TTL_MS, SESSION_TOKEN_MAX_TTL_MS, SESSION_TOKEN_TOUCH_INTERVAL_MS } from '../config.js';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import { LOGIN_GRANT_KINDS, type LoginGrantKind } from '../contract/auth.js';
import { LOGIN_SCOPES, type LoginScope, type PairedDevice } from '../contract/remoteControl.js';
import { identityProofInput, loginPublicIdInput } from '../contract/identity.js';
import { cameOverSsh } from '../ssh-forward/listener.js';
import { isToolChallenge, TOOL_CHALLENGE_HEADER, TOOL_PROOF_HEADER, toolProof } from '../tool-token/proof.js';
import { digest } from './digest.js';
import { LOCAL_LOGIN_SOURCE } from './lockout.js';
import { dropMediaTokensOf, mediaTokenEntry } from './mediaTokens.js';
import { dropCodesGivenOutBy, loginOfPairingCode, markPairingCodeUsed, usablePairingCode } from './pairing.js';
import { closeWithLogin, endStreamsOf, openedStream, rememberStream, spendTicket, ticketFor, ticketIdentity, type StreamIdentity } from './streamTickets.js';
import type { Account, LoginGrant } from './types.js';

// This whole file's job: nobody gets past /auth/login without the exact
// AUTH_USERNAME/AUTH_PASSWORD_HASH from .env, and every other route (except
// /health) requires a valid token from having logged in — enforced in
// server.ts's requireAuth middleware, not just hidden behind a frontend
// login screen. This backend can create tmux sessions, browse the
// filesystem, and launch CLI agents; once it's reachable from outside
// localhost (tailscale serve, or the native app's SSH port forward), that's
// not optional.

// Login tokens. Kept in memory and, once main.ts has called
// loadSessionTokens, mirrored to a file so a restart doesn't log every
// phone out (see there for what is and isn't written).
//
// Keyed by the token's SHA-256, not the token (digest.ts).
//
// passwordFingerprint ties the token to the password it was issued under
// (see passwordFingerprint below); lastUsedAt drives the idle expiry
// (SESSION_TOKEN_IDLE_TTL_MS).
//
// device is what the device called itself when it signed in (shown in the
// login list); grantedBy, for a login another signed-in device let in
// (approving its request, or showing it an invite code), which login that
// was — see LoginGrant.
//
// scope (遠端控制, remote-control/): what the login may do while remote
// control is off — 'local' always works, 'remote' only while it is on.
// Fixed when the pairing it came from was given out, never guessed from
// the address a request came from (an SSH forward looks like this
// computer). A login saved before scopes existed is 'remote'.
type SessionEntry = {
  account: Account; passwordFingerprint: string; createdAt: number; lastUsedAt: number;
  device?: string; grantedBy?: LoginGrant; scope: LoginScope;
};
const validTokens = new Map<string, SessionEntry>();
const pendingRevocations = new Map<string, Account>();

const SCRYPT_KEY_LENGTH = 64;
const SALT_LENGTH = 16;

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  // timingSafeEqual throws on a length mismatch rather than returning
  // false — comparing lengths first and short-circuiting is fine here
  // since length alone isn't a meaningful side-channel (a wrong-length
  // guess is already wrong, same as a wrong-length one that happens to
  // match — nothing about *how* it's wrong leaks anything else).
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// Stored as "scrypt:<saltHex>:<hashHex>" so the .env file never holds the
// plaintext password — only `npm run set-credentials` (scripts/set-credentials.ts)
// ever sees the plaintext, and only long enough to hash it.
export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_LENGTH);
  const hash = scryptSync(password, salt, SCRYPT_KEY_LENGTH);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

// Async so a burst of guesses can't stall every other request: scryptSync
// blocks the event loop for the whole derivation, which made each wrong
// password a small denial of service on top of a guess.
const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

// Stands in for a stored hash that doesn't exist (no such username) or
// can't be parsed, so every login attempt costs exactly one scrypt either
// way. Its salt and expected value are arbitrary: nothing is meant to match
// it, it only has to cost the same as a real verification.
const DUMMY_HASH = { salt: Buffer.alloc(SALT_LENGTH), expected: Buffer.alloc(SCRYPT_KEY_LENGTH) };

let scryptRuns = 0;

function parsePasswordHash(stored: string): { salt: Buffer; expected: Buffer } | null {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return null;
  const [, saltHex, hashHex] = parts;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (expected.length !== SCRYPT_KEY_LENGTH) return null;
  return { salt, expected };
}

// Always runs scrypt exactly once — against the dummy when there's nothing
// real to check — so how long it takes says nothing about whether the
// account exists or how its hash is stored.
async function verifyPasswordHash(password: string, stored: string | null): Promise<boolean> {
  const parsed = stored === null ? null : parsePasswordHash(stored);
  const { salt, expected } = parsed ?? DUMMY_HASH;
  scryptRuns += 1;
  const actual = await scryptAsync(password, salt, SCRYPT_KEY_LENGTH);
  return timingSafeEqual(actual, expected) && parsed !== null;
}

// How many password verifications have run, so a test can check that an
// unknown username still pays for one (wall-clock timing is too noisy to
// assert on).
export function __scryptRunsForTests(): number {
  return scryptRuns;
}

// Extra accounts that work only from this machine, for local tooling (an
// automated browser checking the UI) that should never be a way in from
// outside. AUTH_LOCAL_USERS is "name=scrypt:salt:hash", ";"-separated; like
// AUTH_PASSWORD_HASH it holds only hashes. Set it outside the project (the
// service's environment), never in the repo.
function localUsers(): { username: string; passwordHash: string }[] {
  return (process.env.AUTH_LOCAL_USERS ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const at = entry.indexOf('=');
      return at > 0 ? { username: entry.slice(0, at).trim(), passwordHash: entry.slice(at + 1).trim() } : null;
    })
    .filter((user): user is { username: string; passwordHash: string } => !!user && !!user.username && !!user.passwordHash);
}

// The account these credentials belong to, or null. Costs the same however
// it fails: every account's name is compared (no stopping at the first
// match), and exactly one scrypt runs — against a dummy hash when no name
// matched — so the timing doesn't tell a caller whether a username, or a
// local-only account, exists.
export async function verifyCredentials(username: string, password: string): Promise<Account | null> {
  const expectedUser = process.env.AUTH_USERNAME ?? '';
  const passwordHash = process.env.AUTH_PASSWORD_HASH ?? '';
  const candidates: { account: Account; passwordHash: string }[] = [];
  // Unconfigured must mean "nobody gets in," not "anyone does" — an empty
  // .env value should never accidentally become an open door.
  if (expectedUser && passwordHash) candidates.push({ account: { username: expectedUser, localOnly: false }, passwordHash });
  for (const user of localUsers()) candidates.push({ account: { username: user.username, localOnly: true }, passwordHash: user.passwordHash });
  let match: (typeof candidates)[number] | null = null;
  for (const candidate of candidates) {
    const same = safeEqual(username, candidate.account.username);
    // The first match wins (the main account over a same-named local one),
    // but the loop still compares every name.
    if (same && match === null) match = candidate;
  }
  const ok = await verifyPasswordHash(password, match?.passwordHash ?? null);
  return ok && match ? match.account : null;
}

// Straight from this machine, not relayed. The API listens on loopback
// only, so every request arrives over loopback. `tailscale serve` adds
// forwarding headers, which a direct local connection doesn't have, so it
// is told apart by them. Any of these headers counts, whoever sent it: a
// relay set up by hand in front of the API (unsupported, but possible)
// must never pass as this machine.
//
// The apps' SSH port forward has no such header either: sshd connects to
// the API over loopback. It is told apart by where it arrives — the SSH
// listener, a port of its own that a device key's authorized_keys line is
// the only one allowed to forward to (ssh-forward/listener.ts; docs/specs/
// ssh-servers.md §3.3, 經 SSH 轉送的請求, 2026-11-17). Reaching this
// computer's sshd is not being at it: a request there is never local, so
// no local-only account, local tool token, local login bucket, or local
// pass through remote control's gate. During the move to that listener a
// device that hasn't moved yet still forwards to the API's own port and
// looks local, until its line is narrowed (ssh-access/forwardMove.ts).
const FORWARDING_HEADERS = ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'forwarded'];

export function isLocalRequest(req: { socket: { remoteAddress?: string | undefined }; headers: IncomingHttpHeaders }): boolean {
  if (cameOverSsh(req)) return false;
  const address = req.socket.remoteAddress ?? '';
  const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  return loopback && FORWARDING_HEADERS.every((header) => req.headers[header] === undefined);
}

// Who is really on the other end, for counting failed logins. Everything
// from outside arrives over loopback (see isLocalRequest), so the socket
// address alone would put every caller in one bucket, letting a few wrong
// guesses from anywhere lock everyone out. The relay names the real client,
// but only in the part of a header the relay itself wrote:
// - `tailscale serve` (Go's httputil.ReverseProxy) puts the address it saw
//   *last* in X-Forwarded-For; anything before it is the caller's own
//   invention, and trusting the first one let every guess claim a fresh
//   source and dodge the lockout.
// - CF-Connecting-IP and X-Real-IP aren't used: tailscale serve passes a
//   client's own value through untouched, so trusting either would let
//   every guess name a new source.
// - A direct request from this computer (isLocalRequest) is
//   LOCAL_LOGIN_SOURCE (lockout.ts), a bucket of its own.
// - A request on the SSH listener is SSH_LOGIN_SOURCE: every device's SSH
//   forward arrives from sshd on loopback, so they can't be told apart;
//   one bucket of their own that counts toward the global limit like any
//   other device (only a device whose key is in authorized_keys gets there).
export const SSH_LOGIN_SOURCE = 'ssh-forward';

export function loginSource(req: { ip?: string | undefined; headers: IncomingHttpHeaders; socket?: { remoteAddress?: string | undefined } }): string {
  if (req.socket && cameOverSsh(req as { socket: object })) return SSH_LOGIN_SOURCE;
  if (req.socket && isLocalRequest({ socket: req.socket, headers: req.headers })) return LOCAL_LOGIN_SOURCE;
  const joined = (value: string | string[] | undefined) => (Array.isArray(value) ? value.join(',') : value);
  const lastHop = joined(req.headers['x-forwarded-for'])?.split(',').pop()?.trim();
  return lastHop || req.ip || 'unknown';
}

// Tools on this machine (the hestia command) authenticate with a
// token made fresh each time the API starts, written to a file only this
// user can read — being able to read it is the proof. Like a local-only
// account it's accepted only from a direct local connection, sent in the
// X-Hestia-Token header.
export const LOCAL_TOOL_HEADER = 'x-hestia-token';
const LOCAL_TOOL_ACCOUNT: Account = { username: 'cli', localOnly: true };
let localToolToken: string | null = null;

export async function issueLocalToolToken(file: string): Promise<void> {
  const token = randomBytes(32).toString('hex');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${token}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
  invalidateLocalToolStreams();
  localToolToken = token;
}

function localToolAccount(headers: IncomingHttpHeaders, local: boolean): Account | null {
  const sent = headers[LOCAL_TOOL_HEADER];
  if (!local || !localToolToken || typeof sent !== 'string') return null;
  return safeEqual(sent, localToolToken) ? LOCAL_TOOL_ACCOUNT : null;
}

// Before the hestia command sends the token it asks the API to prove it
// holds it (tool-token/proof.ts): the answer to its challenge, on a
// request from this computer only, and only once the token exists.
export function answerToolChallenge(
  req: { socket: { remoteAddress?: string | undefined }; headers: IncomingHttpHeaders },
  res: { setHeader(name: string, value: string): unknown },
  next: () => void,
): void {
  const challenge = req.headers[TOOL_CHALLENGE_HEADER];
  if (localToolToken && isToolChallenge(challenge) && isLocalRequest(req)) res.setHeader(TOOL_PROOF_HEADER, toolProof(localToolToken, challenge));
  next();
}

type AuthRequest = { socket: { remoteAddress?: string | undefined }; headers: IncomingHttpHeaders };

// `Authorization: Bearer <token>` — how every client sends the token login
// handed it. Never a cookie: a browser attaches a cookie to requests other
// sites make too (a form posted from anywhere), a header only the page
// holding the token can set.
export function bearerToken(headers: IncomingHttpHeaders): string | undefined {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(headers.authorization ?? '');
  return match?.[1];
}

// The login tokens a request carries: its bearer token, if any.
export function sessionTokensOf(req: AuthRequest): string[] {
  const token = bearerToken(req.headers);
  return token ? [token] : [];
}

// The login token that authenticates this request (its bearer token), and
// its account — not the local tool token, which isn't a login.
export function sessionForRequest(req: AuthRequest): { token: string; account: Account } | null {
  const local = isLocalRequest(req);
  for (const token of sessionTokensOf(req)) {
    const account = accountForToken(token, local);
    if (account) return { token, account };
  }
  return null;
}

export function sessionAccountForRequest(req: AuthRequest): Account | null {
  return sessionForRequest(req)?.account ?? null;
}

// Who a request is from: its login token, or the local
// tool token.
// Whether this is the local tool itself (the hestia command): its
// token, over a direct local connection. Not any login, whatever its name.
export function isLocalToolRequest(req: AuthRequest): boolean {
  return localToolAccount(req.headers, isLocalRequest(req)) !== null;
}

export function accountForRequest(req: AuthRequest): Account | null {
  return sessionAccountForRequest(req) ?? localToolAccount(req.headers, isLocalRequest(req));
}

export function __setLocalToolTokenForTests(token: string | null): void {
  invalidateLocalToolStreams();
  localToolToken = token;
}

// ---------- login tokens on disk ----------
//
// What the file holds per token: its SHA-256 (the same key as validTokens —
// never the token, so reading the file doesn't let anyone in), whose it is,
// a fingerprint of the password hash it was issued under, and when it was
// made and last used. Written atomically with mode 0600, like the other
// secrets in the state dir. Stream tickets, media tokens, pairing codes and
// the local tool token are deliberately not here: they are short-lived or
// made fresh each start, and losing them on a restart costs nothing.
type StoredSessionToken = {
  digest: string;
  username: string;
  localOnly: boolean;
  passwordFingerprint: string;
  createdAt: number;
  lastUsedAt: number;
  device?: string;
  grantedBy?: LoginGrant;
  /** Absent in a file from before scopes: 'remote'. */
  scope?: LoginScope;
};

function storedDevice(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' && value.length <= 80 ? value : undefined;
}

function storedGrant(value: unknown): LoginGrant | undefined {
  const v = value as Partial<LoginGrant> | null;
  if (typeof v !== 'object' || v === null) return undefined;
  if (!(LOGIN_GRANT_KINDS as readonly unknown[]).includes(v.kind)) return undefined;
  if (typeof v.session !== 'string' || !/^[0-9a-f]{64}$/.test(v.session)) return undefined;
  if (v.device !== null && storedDevice(v.device) === undefined) return undefined;
  if (!Number.isFinite(v.at)) return undefined;
  return { kind: v.kind as LoginGrantKind, session: v.session, device: v.device ?? null, at: v.at as number };
}
const SESSION_TOKENS_FILE_VERSION = 1;

// Null until loadSessionTokens: before that nothing is written, so a write
// can never land before the saved tokens were read (and wipe them), and a
// test that only issues tokens never touches a real state dir.
let sessionTokenFile: JsonFileStore<StoredSessionToken[]> | null = null;
let lastSessionTokenWrite: Promise<void> = Promise.resolve();

// Changing the password (the installer or `npm run set-credentials`
// writes a new AUTH_PASSWORD_HASH, freshly salted even for the same
// password) should log everyone out: that's usually why it gets changed.
// So each token remembers which hash it was issued under, and at startup a
// token whose hash is no longer the account's is dropped. Only a digest of
// the hash is kept — the hash itself already lives in .env and has no
// business being copied around.
function passwordFingerprint(passwordHash: string): string {
  return createHash('sha256').update(`hestia-session:${passwordHash}`).digest('hex');
}

// The account's current password hash, or null when the account no longer
// exists (AUTH_USERNAME renamed, a local user removed from
// AUTH_LOCAL_USERS). The local-only flag is part of who it is: a main
// account token never turns into a local user's, or the other way round.
function currentPasswordHash(account: Account): string | null {
  if (account.localOnly) return localUsers().find((user) => user.username === account.username)?.passwordHash ?? null;
  const mainUser = process.env.AUTH_USERNAME ?? '';
  const mainHash = process.env.AUTH_PASSWORD_HASH ?? '';
  return mainUser && mainHash && account.username === mainUser ? mainHash : null;
}

function isStoredSessionToken(value: unknown): value is StoredSessionToken {
  const v = value as Partial<StoredSessionToken> | null;
  return (
    typeof v === 'object' && v !== null &&
    typeof v.digest === 'string' && /^[0-9a-f]{64}$/.test(v.digest) &&
    typeof v.username === 'string' && v.username !== '' &&
    typeof v.localOnly === 'boolean' &&
    typeof v.passwordFingerprint === 'string' &&
    Number.isFinite(v.createdAt) && Number.isFinite(v.lastUsedAt)
  );
}

// Anything but the current shape throws, and loadSessionTokens starts
// empty: a login is cheap to redo, guessing at a file we don't understand
// isn't worth it. Malformed entries in a good file are skipped one by one.
function decodeSessionTokens(raw: unknown): StoredSessionToken[] {
  const file = raw as { version?: unknown; tokens?: unknown } | null;
  if (typeof file !== 'object' || file === null || file.version !== SESSION_TOKENS_FILE_VERSION || !Array.isArray(file.tokens)) {
    throw new Error(`not a version ${SESSION_TOKENS_FILE_VERSION} login token file`);
  }
  // The optional fields are only shown: a malformed one is dropped on its
  // own, never the login with it.
  return file.tokens.filter(isStoredSessionToken).map((record) => {
    const { device, grantedBy, scope, ...rest } = record;
    const kept: StoredSessionToken = { ...rest };
    const name = storedDevice(device);
    const grant = storedGrant(grantedBy);
    if (name) kept.device = name;
    if (grant) kept.grantedBy = grant;
    // Anything else (none, or a value this build doesn't know) is left out: read as 'remote'.
    if ((LOGIN_SCOPES as readonly unknown[]).includes(scope)) kept.scope = scope;
    return kept;
  });
}

function persistSessionTokens(): void {
  if (!sessionTokenFile) return;
  const records: StoredSessionToken[] = [...validTokens].map(([key, entry]) => ({
    digest: key,
    username: entry.account.username,
    localOnly: entry.account.localOnly,
    passwordFingerprint: entry.passwordFingerprint,
    createdAt: entry.createdAt,
    lastUsedAt: entry.lastUsedAt,
    ...(entry.device ? { device: entry.device } : {}),
    ...(entry.grantedBy ? { grantedBy: entry.grantedBy } : {}),
    scope: entry.scope,
  }));
  // Background issuance/touch writes log failures. Revocation routes also
  // await this original promise and fail rather than claiming durability.
  lastSessionTokenWrite = sessionTokenFile.save(records);
  void lastSessionTokenWrite.catch((err: unknown) => {
    console.error(`hestia: could not save login tokens: ${err instanceof Error ? err.message : String(err)}`);
  });
}

// Explicit retry writes the latest state even if the token was already
// removed from memory during a failed earlier request.
export async function persistSessionRevocations(): Promise<void> {
  const pending = [...pendingRevocations.keys()];
  if (!pending.length) return;
  persistSessionTokens();
  await lastSessionTokenWrite;
  for (const key of pending) pendingRevocations.delete(key);
}

// Called once at startup, before the server listens: brings back the login
// tokens saved by earlier runs, minus those that expired, whose account is
// gone, or whose password has changed since, and from then on keeps the
// file in step. A missing file is a first start; an unreadable or
// unfamiliar one is logged and replaced — never a reason not to start.
export async function loadSessionTokens(file: string): Promise<void> {
  const store = jsonFileStore<StoredSessionToken[]>({
    path: file,
    empty: () => [],
    decode: decodeSessionTokens,
    encode: (tokens) => ({ version: SESSION_TOKENS_FILE_VERSION, tokens }),
    mode: 0o600,
  });
  let stored: StoredSessionToken[] = [];
  let rewrite = false;
  try {
    stored = await store.load();
  } catch (err) {
    console.warn(`hestia: ignoring unreadable login token file ${file} (${err instanceof Error ? err.message : String(err)}); saved logins are gone`);
    rewrite = true;
  }
  const now = Date.now();
  let restored = 0;
  unscopedLogins = 0;
  // Told once the file is in step (announceEnded): a password changed or an
  // account gone takes the login back, one idle too long has lapsed.
  const ended: { key: string; how: LoginEnd }[] = [];
  for (const record of stored) {
    const account: Account = { username: record.username, localOnly: record.localOnly };
    const hash = currentPasswordHash(account);
    if (!hash || passwordFingerprint(hash) !== record.passwordFingerprint || isExpired(record, now)) {
      ended.push({ key: record.digest, how: !hash || passwordFingerprint(hash) !== record.passwordFingerprint ? 'revoked' : 'expired' });
      rewrite = true;
      continue;
    }
    // A token issued in this run before the load (none in practice) wins.
    if (validTokens.has(record.digest)) continue;
    validTokens.set(record.digest, {
      account, passwordFingerprint: record.passwordFingerprint, createdAt: record.createdAt, lastUsedAt: record.lastUsedAt,
      ...(record.device ? { device: record.device } : {}),
      ...(record.grantedBy ? { grantedBy: record.grantedBy } : {}),
      scope: record.scope ?? defaultScope(account),
    });
    if (!record.scope && !account.localOnly) unscopedLogins += 1;
    restored += 1;
  }
  sessionTokenFile = store;
  if (rewrite) persistSessionTokens();
  for (const { key, how } of ended) announceEnded(key, how);
  const dropped = stored.length - restored;
  console.log(`hestia: restored ${restored} login token(s)${dropped > 0 ? `, dropped ${dropped} expired or no longer valid` : ''}`);
}

// How many of the logins brought back by the last loadSessionTokens were
// saved before scopes existed (a local-only account's don't count: it only
// ever works from here). remote-control/'s one-time migration reads it: a
// host someone already controls from another device starts with remote
// control on, so upgrading cuts nobody off.
let unscopedLogins = 0;
export function unscopedLoginCount(): number {
  return unscopedLogins;
}

/** A login's scope when nothing says otherwise: a local-only account's is 'local', the rest 'remote'. */
function defaultScope(account: Account): LoginScope {
  return account.localOnly ? 'local' : 'remote';
}

// Tests only: resolves once the last write started has landed (or failed).
export function __sessionTokensWrittenForTests(): Promise<void> {
  return lastSessionTokenWrite;
}

function isExpired(entry: { createdAt: number; lastUsedAt: number }, now: number): boolean {
  return now - entry.lastUsedAt >= SESSION_TOKEN_IDLE_TTL_MS || now - entry.createdAt >= SESSION_TOKEN_MAX_TTL_MS;
}

// Everything that ends with a login, whatever ended it.
function dropSession(key: string): void {
  validTokens.delete(key);
  endStreamsOf(key);
  dropMediaTokensOf(key);
}

// The entry behind a token digest, if it hasn't expired; an expired one is
// dropped on the spot (with its image tokens), on disk too, and told as lapsed.
function liveSession(key: string, now = Date.now()): SessionEntry | undefined {
  const entry = validTokens.get(key);
  if (!entry) return undefined;
  if (!isExpired(entry, now)) return entry;
  dropSession(key);
  persistSessionTokens();
  announceEnded(key, 'expired');
  return undefined;
}

/**
 * Drops every login that has lapsed and tells each one (onLoginSessionEnded,
 * 'expired'): a device nobody opens again would otherwise keep what was tied
 * to its login (its SSH line, push's action key) until it next came back.
 * main.ts runs it on a timer; issuing a login runs it too.
 */
export function sweepExpiredLogins(now = Date.now()): number {
  const lapsed = [...validTokens].filter(([, entry]) => isExpired(entry, now)).map(([key]) => key);
  for (const key of lapsed) dropSession(key);
  if (lapsed.length) persistSessionTokens();
  for (const key of lapsed) announceEnded(key, 'expired');
  return lapsed.length;
}

// Without an account: the main one (AUTH_USERNAME). `meta`: the device's
// own name, and who let it in (LoginGrant), for the login list; its scope
// ('remote' unless said, 'local' for a local-only account).
export function issueSessionToken(
  account: Account = { username: process.env.AUTH_USERNAME ?? '', localOnly: false },
  meta: { device?: string | null; grantedBy?: LoginGrant; scope?: LoginScope } = {},
): string {
  const now = Date.now();
  // Swept here, like the other token maps: tokens of devices nobody uses
  // any more would otherwise sit in the file until the next restart.
  sweepExpiredLogins(now);
  const token = randomBytes(32).toString('hex');
  validTokens.set(digest(token), {
    account,
    passwordFingerprint: passwordFingerprint(currentPasswordHash(account) ?? ''),
    createdAt: now,
    lastUsedAt: now,
    ...(meta.device ? { device: meta.device } : {}),
    ...(meta.grantedBy ? { grantedBy: meta.grantedBy } : {}),
    scope: account.localOnly ? 'local' : meta.scope ?? 'remote',
  });
  persistSessionTokens();
  return token;
}

// The token's account, if it's valid for a request arriving this way — a
// local-only account's token is refused from outside. An accepted use
// counts as activity for the idle expiry, recorded at most once per
// SESSION_TOKEN_TOUCH_INTERVAL_MS so requests don't each rewrite the file.
export function accountForToken(token: string | undefined, local: boolean): Account | null {
  if (token === undefined) return null;
  const now = Date.now();
  const entry = liveSession(digest(token), now);
  if (!entry || (entry.account.localOnly && !local)) return null;
  if (now - entry.lastUsedAt >= SESSION_TOKEN_TOUCH_INTERVAL_MS) {
    entry.lastUsedAt = now;
    persistSessionTokens();
  }
  return entry.account;
}

export function isValidToken(token: string | undefined): boolean {
  return token !== undefined && liveSession(digest(token)) !== undefined;
}

// Also ends every image token handed out under it (issueMediaToken).
export function revokeToken(token: string | undefined): boolean {
  if (!token) return false;
  const key = digest(token);
  const entry = validTokens.get(key);
  if (entry) pendingRevocations.set(key, entry.account);
  const pending = pendingRevocations.has(key);
  dropSession(key);
  if (entry) {
    persistSessionTokens();
    announceRevoked(key);
  }
  return pending;
}

function streamIdentity(req: AuthRequest): StreamIdentity | null {
  const session = sessionForRequest(req);
  if (session) return { account: session.account, session: digest(session.token), localTool: false };
  if (isLocalToolRequest(req) && localToolToken) return { account: LOCAL_TOOL_ACCOUNT, session: digest(localToolToken), localTool: true };
  return null;
}

function liveStreamIdentity(identity: StreamIdentity): boolean {
  return identity.localTool
    ? localToolToken !== null && digest(localToolToken) === identity.session
    : liveSession(identity.session) !== undefined;
}

// The one-use ticket a stream opens with (streamTickets.ts), for whoever asks.
export function issueStreamTicket(req: AuthRequest): string | null {
  const identity = streamIdentity(req);
  return identity ? ticketFor(identity) : null;
}

export function authenticateStreamRequest(req: AuthRequest, ticket?: string): Account | null {
  let identity = streamIdentity(req);
  if (!identity && ticket !== undefined) {
    const spent = spendTicket(ticket);
    if (spent && (!spent.account.localOnly || isLocalRequest(req)) && liveStreamIdentity(spent)) identity = spent;
  }
  if (!identity) return null;
  rememberStream(req, identity);
  return identity.account;
}

// Which login an opened stream (authenticateStreamRequest) belongs to, and
// which a request comes from, said the same way (a digest, never the
// token): the streams on one connection (streams/mux.ts) are added only by
// the login that opened it.
export function streamLoginOf(req: object): string | null {
  return openedStream(req)?.session ?? null;
}

export function requestLoginOf(req: AuthRequest): string | null {
  return streamIdentity(req)?.session ?? null;
}

// Every send and heartbeat rechecks expiry; revocation also closes the
// response immediately, even when there are no events to trigger a check.
export function streamAuthentication(req: object, close: () => void): { valid: () => boolean; dispose: () => void } {
  const identity = openedStream(req);
  if (!identity) return { valid: () => false, dispose: () => {} };
  return { valid: () => liveStreamIdentity(identity), dispose: closeWithLogin(identity.session, close) };
}

function publicSessionId(key: string): string {
  return createHash('sha256').update(loginPublicIdInput(key)).digest('hex');
}

// For a login no one holds: the same shape of answer from a key that is
// this process's own, so the proof says nothing about which logins exist.
const UNKNOWN_LOGIN_KEY = randomBytes(32).toString('hex');

/**
 * POST /identity/proof's mac (contract/identity.ts): HMAC-SHA256 keyed by
 * the digest of the token whose public id is `session` — what only a
 * backend holding that login can give — over the nonce.
 */
export function identityProofMac(session: string, nonce: string): string {
  const now = Date.now();
  let key: string | null = null;
  for (const candidate of validTokens.keys()) {
    if (publicSessionId(candidate) === session && liveSession(candidate, now)) {
      key = candidate;
      break;
    }
  }
  return createHmac('sha256', key ?? `${UNKNOWN_LOGIN_KEY}:${session}`).update(identityProofInput(nonce)).digest('base64url');
}

function stillSignedIn(key: string, now: number): boolean {
  const entry = validTokens.get(key);
  return !!entry && !isExpired(entry, now);
}

/**
 * The signed-in device letting another one in (device-approval's 允許,
 * device-invite's code): its login's digest and name — the name it signed
 * in with, or for a login from before names were kept, the one it gives
 * now (`claimed`). Null without a user's login (the local tool token).
 */
export function granterForRequest(req: AuthRequest, claimed?: unknown): { session: string; device: string | null } | null {
  const session = sessionForRequest(req);
  if (!session) return null;
  const key = digest(session.token);
  return { session: key, device: validTokens.get(key)?.device ?? cleanDevice(claimed) };
}

export function listLoginSessions(token: string, account: Account): import('../contract/auth.js').LoginSession[] {
  const now = Date.now();
  const sessions: import('../contract/auth.js').LoginSession[] = [];
  for (const [key, entry] of validTokens) {
    if (!liveSession(key, now) || entry.account.username !== account.username || entry.account.localOnly !== account.localOnly) continue;
    const grant = entry.grantedBy;
    sessions.push({ id: publicSessionId(key), createdAt: entry.createdAt, lastUsedAt: entry.lastUsedAt,
      expiresAt: Math.min(entry.createdAt + SESSION_TOKEN_MAX_TTL_MS, entry.lastUsedAt + SESSION_TOKEN_IDLE_TTL_MS), current: key === digest(token),
      ...(entry.device ? { device: entry.device } : {}),
      // The granting login's digest stays here: only whether it still exists goes out.
      ...(grant ? { grantedBy: { kind: grant.kind, device: grant.device, at: grant.at, signedIn: stillSignedIn(grant.session, now) } } : {}),
    });
  }
  return sessions.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * The devices paired with a remote login (遠端控制's 已配對的裝置), newest
 * first: the main account's, each with who added it when another paired
 * device did. Local logins (this computer) always work and aren't listed.
 * `token`: the login reading it, marked `current`.
 */
export function listPairedDevices(token: string | null): PairedDevice[] {
  const now = Date.now();
  const mine = token ? digest(token) : null;
  const devices: PairedDevice[] = [];
  for (const [key, entry] of validTokens) {
    if (!liveSession(key, now) || entry.account.localOnly || entry.scope !== 'remote') continue;
    const grant = entry.grantedBy;
    devices.push({
      id: publicSessionId(key), device: entry.device ?? null, createdAt: entry.createdAt, lastUsedAt: entry.lastUsedAt, current: key === mine,
      ...(grant ? { addedBy: { device: grant.device, at: grant.at } } : {}),
    });
  }
  return devices.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * The scope of what a request is made with (remote-control/'s gate): its
 * bearer token, the stream ticket or the image token in its query (looked
 * at, not spent), or the local tool token ('local'). Null with none of
 * them, or one that doesn't hold (the route refuses it on its own).
 */
export function requestScope(req: AuthRequest & { query?: unknown }): LoginScope | null {
  const local = isLocalRequest(req);
  if (localToolAccount(req.headers, local)) return 'local';
  const query = (req.query ?? {}) as Record<string, unknown>;
  const keys: string[] = [];
  const bearer = bearerToken(req.headers);
  if (bearer) keys.push(digest(bearer));
  if (typeof query.ticket === 'string') {
    const ticket = ticketIdentity(query.ticket);
    if (ticket?.localTool) return 'local';
    if (ticket) keys.push(ticket.session);
  }
  if (typeof query.media === 'string') {
    const media = mediaTokenEntry(query.media);
    if (media) keys.push(media.session);
  }
  let scope: LoginScope | null = null;
  for (const key of keys) {
    const entry = validTokens.get(key);
    if (!entry) continue;
    // Any remote one decides: a request never gets more by carrying a local one beside it.
    if (entry.scope === 'remote') return 'remote';
    scope = 'local';
  }
  return scope;
}

/**
 * The login a request is made with, by the id the login list shows it
 * under (LoginSession.id), for what's tied to that login and must end with
 * it (onLoginSessionRevoked); null without one (the local tool token).
 */
export function loginSessionIdForRequest(req: AuthRequest): string | null {
  const session = sessionForRequest(req);
  return session ? publicSessionId(digest(session.token)) : null;
}

// What ends with a login, told on every way it ends:
// - 'revoked': taken back — the login list's 移除 (revokeLoginSession), a
//   used code taken back (revokePairing: hestia pair, the invite, push and
//   approval codes), the device signing out (revokeToken), and at startup a
//   login whose password changed or whose account is gone.
// - 'expired': lapsed (idle or too old), found on use, by the sweep
//   (sweepExpiredLogins) or at startup.
// push/index.ts drops a taken-back login's subscriptions and keeps a lapsed one's
// notices readable (a phone not opened for a month still gets told), but
// never its action key; ssh-access/ takes back the device's SSH line
// either way. What missed the telling (a listener wired after startup, a
// failed write) is reconciled against isLoginSessionLive.
export type LoginEnd = 'revoked' | 'expired';
const endedListeners = new Set<(id: string, how: LoginEnd) => void>();

/** Calls `listener` with a login's id (loginSessionIdForRequest) each time one ends, and how; returns the way to stop. */
export function onLoginSessionEnded(listener: (id: string, how: LoginEnd) => void): () => void {
  endedListeners.add(listener);
  return () => endedListeners.delete(listener);
}

/** onLoginSessionEnded for taken-back logins only. */
export function onLoginSessionRevoked(listener: (id: string) => void): () => void {
  return onLoginSessionEnded((id, how) => { if (how === 'revoked') listener(id); });
}

function announceEnded(key: string, how: LoginEnd): void {
  const id = publicSessionId(key);
  for (const listener of endedListeners) {
    try {
      listener(id, how);
    } catch (err) {
      console.warn('[auth] login_end_listener_failed: a listener for an ended login failed', err);
    }
  }
}

function announceRevoked(key: string): void {
  announceEnded(key, 'revoked');
}

/** Whether the login with this id (LoginSession.id) still holds: what a key tied to a login checks on each use. */
export function isLoginSessionLive(id: string): boolean {
  const now = Date.now();
  for (const key of validTokens.keys()) if (publicSessionId(key) === id) return liveSession(key, now) !== undefined;
  return false;
}

// Takes back the login under `key` and, transitively, every login it let in
// (grantedBy.session: a code it gave out, a request it approved), so a
// stolen device taken back can't leave a second one behind; the codes they
// gave out that nobody used yet stop working too. Each is told as revoked
// and left in pendingRevocations for the caller to persist. Not for a
// device signing itself out (revokeToken): that one is choosing to leave,
// not being found out, and whoever it let in stays.
function revokeWithGrantees(first: string): void {
  const gone = new Set<string>();
  const queue = [first];
  while (queue.length) {
    const key = queue.shift()!;
    if (gone.has(key)) continue;
    gone.add(key);
    for (const [other, entry] of validTokens) if (entry.grantedBy?.session === key && !gone.has(other)) queue.push(other);
    const entry = validTokens.get(key);
    if (!entry) continue;
    pendingRevocations.set(key, entry.account);
    dropSession(key);
    announceRevoked(key);
  }
  dropCodesGivenOutBy(gone);
}

export function revokeLoginSession(id: string, account: Account): boolean {
  for (const [key, entry] of validTokens) {
    if (publicSessionId(key) !== id || entry.account.username !== account.username || entry.account.localOnly !== account.localOnly) continue;
    revokeWithGrantees(key);
    return true;
  }
  return [...pendingRevocations].some(([key, owner]) => publicSessionId(key) === id && owner.username === account.username && owner.localOnly === account.localOnly);
}

// What a device may call itself: printable, one line, short.
export function cleanDevice(device: unknown): string | null {
  const text = (typeof device === 'string' ? device : '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return text || null;
}

// The login token for a good code (pairing.ts), null otherwise; spent either way.
export function redeemPairingCode(code: string, device?: string): string | null {
  const now = Date.now();
  const entry = usablePairingCode(code, now);
  if (!entry) return null;
  const name = cleanDevice(device);
  const token = issueSessionToken(undefined, { device: name, scope: entry.scope, ...(entry.grant ? { grantedBy: entry.grant } : {}) });
  markPairingCodeUsed(code, { at: now, device: name, session: digest(token) });
  return token;
}

// Ends the login a used code became, and the logins it let in since
// (revokeWithGrantees), each told as revoked. False when there is none (not
// used, or no longer remembered).
export function revokePairing(code: string): boolean {
  const session = loginOfPairingCode(code);
  if (!session) return false;
  revokeWithGrantees(session);
  return pendingRevocations.has(session);
}

// The account an image token reads as (mediaTokens.ts); not spent by use.
// Same local-only rule as a login token.
export function mediaTokenAccount(token: string, local: boolean): Account | null {
  const entry = mediaTokenEntry(token);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  if (entry.account.localOnly && !local) return null;
  // The login it came from may have been revoked some other way.
  if (!liveSession(entry.session)) return null;
  return entry.account;
}

function invalidateLocalToolStreams(): void {
  if (localToolToken) endStreamsOf(digest(localToolToken));
}
