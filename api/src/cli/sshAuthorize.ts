// `hestia ssh-authorize`: adds the phone's SSH key to this account's
// authorized_keys by scanning a QR code (ADR 0040 decision 4).
//
//   hestia ssh-authorize [--address HOST]... [--ssh-port N] [--timeout SECONDS]
//   hestia ssh-authorize --public-key 'ssh-ed25519 AAAA… name'
//
// How it works is ssh-access/authorize.ts's (shared with device-invite);
// this file is the terminal around it: the options, the QR code, the
// question (the person sees which device it is here and types y) and the
// lines it prints.
//
// There is no --yes: someone who photographs the QR code can send their own
// key, and the person answering here — right after scanning it themselves,
// with the device's name in front of them — is what stops them. The
// fingerprint isn't asked to be compared any more
// (docs/specs/connect-simplify.md phase 2): the app checks this host's key
// from the QR code itself, and the request is signed with the QR code's
// secret, so comparing a phone's key by eye guarded only a photographed QR
// code, at the cost of a step everyone had to do.
import { connectScanText } from '../contract/connect.js';
import { t } from '../i18n/index.js';
import {
  accountProblem,
  devicePorts,
  keyFileProblem,
  openAuthorizeSession as openSession,
  sshPreflight as preflight,
  type AuthorizeDeps,
  type AuthorizeEvent,
  type AuthorizeSession,
  type SshHostDeps,
  type SshReady,
} from '../ssh-access/authorize.js';
import { authorizeKey, KeyFileError, parsePublicKey, type PublicKey } from '../ssh-access/authorizedKeys.js';
import { sshProblemText } from '../ssh-access/problemText.js';
import { sshdPort, supportsPermitListen } from '../ssh-access/sshdInfo.js';
import { terminalQr } from './terminalQr.js';
import { usageNamed } from './usage.js';

export type { AuthorizeResult, AuthorizeSession } from '../ssh-access/authorize.js';

export const SSH_AUTHORIZE_USAGE = [
  'usage: hestia ssh-authorize [--address HOST]... [--ssh-port N] [--timeout SECONDS]',
  "       hestia ssh-authorize --public-key 'ssh-ed25519 AAAA… name'",
].join('\n');

const DEFAULT_TIMEOUT_S = 180;

export type SshAuthorizeOutcome = { exitCode: number; pairingCode: string | null };

type Options = { addresses: string[]; sshPort: number | null; timeoutS: number; publicKey: string | null };

class UsageError extends Error {}

export function parseSshAuthorizeArgs(args: string[]): Options {
  const options: Options = { addresses: [], sshPort: null, timeoutS: DEFAULT_TIMEOUT_S, publicKey: null };
  const need = (i: number) => {
    const value = args[i];
    if (value === undefined) throw new UsageError(`${args[i - 1]} needs a value`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--address') options.addresses.push(need(++i));
    else if (arg === '--ssh-port') {
      const port = Number(need(++i));
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError('--ssh-port must be a port number');
      options.sshPort = port;
    } else if (arg === '--timeout') {
      const seconds = Number(need(++i));
      if (!Number.isInteger(seconds) || seconds < 30 || seconds > 900) throw new UsageError('--timeout must be 30 to 900 seconds');
      options.timeoutS = seconds;
    } else if (arg === '--public-key') options.publicKey = need(++i);
    else throw new UsageError(`unknown option ${arg}`);
  }
  if (options.publicKey !== null && (options.addresses.length > 0 || options.sshPort !== null)) {
    throw new UsageError('--public-key takes no other options');
  }
  return options;
}

/** Everything the command touches outside itself: this machine's (hostSshDeps), and the terminal; the tests give their own. */
export type SshAuthorizeDeps = SshHostDeps & {
  out: (line: string) => void;
  /** Whether there is a person at a terminal to ask. */
  interactive: boolean;
  /** Asks y/N; false on anything but y, or when `signal` aborts. */
  confirm: (question: string, signal: AbortSignal) => Promise<boolean>;
  /** A pairing code from this install's API; null when it can't give one. */
  issuePairingCode: () => Promise<string | null>;
  /** Calls `cleanup` on Ctrl-C and the like; returns how to stop listening. */
  onInterrupt: (cleanup: () => void) => () => void;
  /** Where the listener listens; the tests' own. Default 127.0.0.1:0. */
  listen?: { host: string; port: number };
};

/** A failure's words: a key file's refusal as it says it, anything else as it is. */
function errorText(error: unknown, commandName: string): string {
  return error instanceof KeyFileError ? sshProblemText(keyFileProblem(error), commandName) : String(error);
}

/** Says why the run stopped, the way every hestia error is said, and ends it with 1. */
function failure(deps: Pick<SshAuthorizeDeps, 'out'>, message: string): SshAuthorizeOutcome {
  deps.out(`hestia: ${message}`);
  return { exitCode: 1, pairingCode: null };
}

/** Runs the command; never exits the process itself. */
export async function sshAuthorize(args: string[], deps: SshAuthorizeDeps): Promise<SshAuthorizeOutcome> {
  const failed = (message: string) => failure(deps, message);
  if (args.includes('--help') || args.includes('-h')) {
    deps.out(usageNamed(SSH_AUTHORIZE_USAGE, deps.commandName));
    return { exitCode: 0, pairingCode: null };
  }
  let options: Options;
  try {
    options = parseSshAuthorizeArgs(args);
  } catch (error) {
    if (error instanceof UsageError) return failed(`${error.message}\n${usageNamed(SSH_AUTHORIZE_USAGE, deps.commandName)}`);
    throw error;
  }
  const account = await accountProblem(deps);
  if ('problem' in account) return failed(sshProblemText(account.problem, deps.commandName));
  if (options.publicKey !== null) return byPublicKey(options.publicKey, deps, sshdPort(account.config));
  return byQrCode(options, deps);
}

/**
 * --public-key: the person pasted the key themselves; same checks, same
 * line. sshd needn't be answering (an older one, or one off for now): the
 * line closes listening only when it is known to read that (NO_LISTEN).
 */
async function byPublicKey(text: string, deps: SshAuthorizeDeps, sshPort: number): Promise<SshAuthorizeOutcome> {
  const key = parsePublicKey(text);
  if (!key) return failure(deps, t('cli.sshAuthorize.keyUnsupported'));
  const comment = text.trim().split(/\s+/).slice(2).join(' ');
  try {
    const noListen = supportsPermitListen(await deps.banner(sshPort));
    const outcome = await authorizeKey(deps.files, key, devicePorts(deps), comment || 'hestia', deps.now(), { line: { noListen } });
    reportOutcome(outcome, key.fingerprint, deps);
    return { exitCode: 0, pairingCode: null };
  } catch (error) {
    if (error instanceof KeyFileError) return failure(deps, errorText(error, deps.commandName));
    throw error;
  }
}

function reportOutcome(outcome: Awaited<ReturnType<typeof authorizeKey>>, fingerprint: PublicKey['fingerprint'], deps: SshAuthorizeDeps): void {
  const vars = { fingerprint, port: deps.hestiaPort };
  if (outcome.result === 'added') deps.out(t('cli.sshAuthorize.added', vars));
  else if (outcome.result === 'merged') deps.out(t('cli.sshAuthorize.merged', vars));
  else {
    deps.out(t(outcome.result === 'present_unrestricted' ? 'cli.sshAuthorize.presentUnrestricted' : 'cli.sshAuthorize.presentOther', vars));
    deps.out(`  ${outcome.suggested}`);
  }
}

/** A session's events as the terminal's lines. */
function say(event: AuthorizeEvent, deps: SshAuthorizeDeps): void {
  switch (event.kind) {
    case 'received':
      deps.out('');
      deps.out(t('cli.sshAuthorize.received', { label: event.label }));
      return;
    case 'declined': return deps.out(t('cli.sshAuthorize.declined'));
    case 'authorized': return reportOutcome(event.outcome, event.fingerprint, deps);
    case 'no_pairing_code': return deps.out(t('cli.sshAuthorize.noPairingCode', { command: deps.commandName }));
    case 'write_failed': return deps.out(`hestia: ${errorText(event.error, deps.commandName)}`);
    case 'cleanup_failed':
      deps.out(`hestia: ${errorText(event.error, deps.commandName)}`);
      deps.out(t('cli.sshAuthorize.cleanupFailed', { comment: event.comment }));
      return;
  }
}

/** The shared session's deps from the terminal's: the question asked here, its events printed. */
function sessionDeps(deps: SshAuthorizeDeps): AuthorizeDeps {
  return {
    ...deps,
    confirm: (signal) => deps.confirm(t('cli.sshAuthorize.confirm'), signal),
    report: (event) => say(event, deps),
  };
}

/** ssh-access's checks before a QR code, the problem in words (connect's reason for no SSH fallback, too). */
export async function sshPreflight(
  options: { addresses: string[]; sshPort: number | null },
  deps: SshAuthorizeDeps,
  maxAddresses?: number,
): Promise<{ ok: true; ready: SshReady } | { ok: false; problem: string }> {
  const pre = await preflight(options, deps, maxAddresses);
  return pre.ok ? pre : { ok: false, problem: sshProblemText(pre.problem, deps.commandName) };
}

/** ssh-access's session, told on this terminal; a problem in words. */
export async function openAuthorizeSession(
  ready: SshReady,
  timeoutS: number,
  deps: SshAuthorizeDeps,
  events: { received?: () => void } = {},
): Promise<AuthorizeSession | { problem: string }> {
  const opened = await openSession(ready, timeoutS, sessionDeps(deps), events);
  return 'problem' in opened ? { problem: sshProblemText(opened.problem, deps.commandName) } : opened;
}

async function byQrCode(options: Options, deps: SshAuthorizeDeps): Promise<SshAuthorizeOutcome> {
  const fail = (message: string) => failure(deps, message);
  const pre = await sshPreflight(options, deps);
  if (!pre.ok) return fail(pre.problem);
  const session = await openAuthorizeSession(pre.ready, options.timeoutS, deps);
  if ('problem' in session) return fail(session.problem);
  try {
    printQr(connectScanText({ url: null, ssh: session.link }), options.timeoutS, deps);
    const result = await session.finished;
    if (result.kind === 'expired') deps.out(t('cli.sshAuthorize.expired'));
    if (result.kind === 'interrupted') deps.out(t('cli.sshAuthorize.interrupted'));
    return result.kind === 'done' ? { exitCode: 0, pairingCode: result.pairingCode } : { exitCode: 1, pairingCode: null };
  } finally {
    await session.cleanup();
  }
}

function printQr(link: string, timeoutS: number, deps: SshAuthorizeDeps): void {
  // Always a terminal here (byQrCode needs one).
  const qr = terminalQr(link, { color: true });
  deps.out([
    '',
    `  ${t('cli.sshAuthorize.scan')}`,
    '',
    ...qr,
    '',
    `  ${t('cli.sshAuthorize.link')}${link}`,
    `  ${t('cli.sshAuthorize.validFor', { minutes: Math.round(timeoutS / 60) })}`,
    `  ${t('cli.sshAuthorize.secret')}`,
    '',
    `  ${t('cli.sshAuthorize.waiting')}`,
  ].join('\n'));
}
