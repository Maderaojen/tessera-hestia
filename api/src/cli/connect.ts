// `hestia connect`: one QR code a phone scans to connect to this host,
// whichever way it can reach it. The
// only command a person is taught: `pair` and `ssh-authorize` still run (the
// installer uses `pair --no-wait`), but --help doesn't list them, and what
// they did is here: --no-ssh is pair's URL half alone, --no-url is
// ssh-authorize's SSH half alone, and --public-key adds a pasted key the
// way `ssh-authorize --public-key` does.
//
//   hestia connect [--url BACKEND_URL] [--address HOST]... [--ssh-port N] [--outside HOST[:PORT]|off] [--no-ssh | --no-url] [--link app|web|both] [--no-wait]
//   hestia connect --public-key 'ssh-ed25519 AAAA… name'
//
// The code carries both halves when it can (contract/connect.ts): the URL
// half (this backend's address and a one-use pairing code, as `hestia pair`)
// and the SSH half (`hestia ssh-authorize`'s one-time key and listener). The
// app tries the URL first and falls back to SSH. A half that can't be
// offered is left out with one line saying why; with neither, it fails.
//
// One QR code lets one phone in: once the pairing code is used, the SSH half
// closes; once a request comes in over SSH, the pairing code is taken back
// (the phone gets a new one after the y here). It ends with one line: which
// device connected, and the chance to take that login back.
//
// --outside saves the way in from outside (ssh-access/outsideAddress.ts) —
// a name or IP and the port a router forwards, 22 unless said — and every
// QR code from then on carries it, this one first; `off` forgets it.
import { connectScanText, endpointText, webPairingLink, type ConnectLink, type PairingCodeResponse, type PairingCodeStatus, type PairingLinkKind, type SshEndpoint } from '../contract/index.js';
import { parseOutsideAddress } from '../ssh-access/outsideAddress.js';
import { t } from '../i18n/index.js';
import { pairBackendUrl, pairLinkKinds } from '../device-joining/pairLink.js';
import { openAuthorizeSession, sshAuthorize, sshPreflight, type AuthorizeResult, type AuthorizeSession, type SshAuthorizeDeps } from './sshAuthorize.js';
import { terminalQr } from './terminalQr.js';
import { usageNamed } from './usage.js';

export const CONNECT_USAGE = [
  'usage: hestia connect [--url BACKEND_URL] [--address HOST]... [--ssh-port N] [--outside HOST[:PORT]|off] [--no-ssh | --no-url] [--link app|web|both] [--no-wait] [--verbose]',
  "       hestia connect --public-key 'ssh-ed25519 AAAA… name'",
].join('\n');

// A combined QR code stays within an 80-column terminal with two addresses
// and two host keys (version 13; the plan's §6.2).
const MAX_ADDRESSES = 2;
const MAX_HOST_KEYS = 2;
const LINK_LIMIT = 440;

export type { PairingCodeStatus };

/** ssh-authorize's world, plus the API calls and the terminal the URL half needs. */
export type ConnectDeps = SshAuthorizeDeps & {
  /** Keeps (or with null forgets) the way in from outside: ssh-access/outsideAddress.ts. */
  saveOutsideAddress: (endpoint: SshEndpoint | null) => Promise<void>;
  /** The backend address from the environment (HESTIA_PUBLIC_URL) and the link kind (HESTIA_PAIR_LINK). */
  envUrl: string | undefined;
  envLinkKind: string | undefined;
  frontendOrigin: string;
  /** This host's name, as the phone and the last line say it. */
  hostName: string;
  /** A new pairing code; null when the API can't be reached. */
  newPairingCode: () => Promise<PairingCodeResponse | null>;
  pairingStatus: (code: string) => Promise<PairingCodeStatus | null>;
  cancelPairingCode: (code: string) => Promise<void>;
  revokePairing: (code: string) => Promise<boolean>;
  /** One line that rewrites itself (the countdown); '' clears it. */
  status: (line: string) => void;
  /** Asks a question and returns the answer ('' on Enter, Ctrl-D or after `timeoutMs`). */
  ask: (question: string, timeoutMs: number) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  /** The terminal's width, when there is one. */
  columns: number | undefined;
};

type Options = {
  url: string | null; addresses: string[]; sshPort: number | null; ssh: boolean; urlHalf: boolean; kinds: PairingLinkKind[]; wait: boolean; publicKey: string | null; verbose: boolean;
  /** --outside: the way in to save (null: forget it); undefined: left as it is. */
  outside?: SshEndpoint | null;
  /** --check: which ways other devices have in, said, no QR code (the installer's last step). */
  check?: boolean;
};

class UsageError extends Error {}

export function parseConnectArgs(args: string[], env: { url: string | undefined; linkKind: string | undefined }): Options {
  const options: Options = { url: env.url ?? null, addresses: [], sshPort: null, ssh: true, urlHalf: true, kinds: ['app'], wait: true, publicKey: null, verbose: false };
  let others = 0;
  let linkChoice = env.linkKind;
  const need = (i: number) => {
    const value = args[i];
    if (value === undefined) throw new UsageError(`${args[i - 1]} needs a value`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--public-key') {
      options.publicKey = need(++i);
      continue;
    }
    others++;
    if (arg === '--url') options.url = need(++i);
    else if (arg === '--address') options.addresses.push(need(++i));
    else if (arg === '--ssh-port') {
      const port = Number(need(++i));
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError('--ssh-port must be a port number');
      options.sshPort = port;
    } else if (arg === '--outside') {
      const value = need(++i);
      const endpoint = value === 'off' ? null : parseOutsideAddress(value);
      if (value !== 'off' && !endpoint) throw new UsageError('--outside must be HOST, HOST:PORT or off');
      options.outside = endpoint;
    } else if (arg === '--no-ssh') options.ssh = false;
    else if (arg === '--no-url') options.urlHalf = false;
    else if (arg === '--link') linkChoice = need(++i);
    else if (arg === '--no-wait') options.wait = false;
    else if (arg === '--check') options.check = true;
    else if (arg === '--verbose') options.verbose = true;
    else throw new UsageError(`unknown option ${arg}`);
  }
  if (options.publicKey !== null && others > 0) throw new UsageError('--public-key takes no other options');
  if (!options.ssh && !options.urlHalf) throw new UsageError('--no-ssh and --no-url leave nothing to connect by');
  const kinds = pairLinkKinds(linkChoice);
  if (!kinds) throw new UsageError(`--link must be web, app or both (got ${JSON.stringify(linkChoice)})`);
  options.kinds = kinds;
  return options;
}

// An SGR colour code (ESC [ … m), built from the char code: a literal ESC in a
// regex is what no-control-regex refuses.
const SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/** How many columns the drawn QR code takes (its widest line, colours left out). */
function qrWidth(lines: string[]): number {
  return Math.max(0, ...lines.map((line) => [...line.replace(SGR, '')].length));
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Runs the command; never exits the process itself. 0 once a phone connected. */
export async function connect(args: string[], deps: ConnectDeps): Promise<number> {
  const usage = usageNamed(CONNECT_USAGE, deps.commandName);
  if (args.includes('--help') || args.includes('-h')) {
    deps.out(usage);
    return 0;
  }
  let options: Options;
  try {
    options = parseConnectArgs(args, { url: deps.envUrl, linkKind: deps.envLinkKind });
  } catch (error) {
    if (error instanceof UsageError) {
      deps.out(`hestia: ${error.message}\n${usage}`);
      return 1;
    }
    throw error;
  }
  // The way in from outside, saved before anything reads it.
  if (options.outside !== undefined) {
    try {
      await deps.saveOutsideAddress(options.outside);
      deps.out(options.outside ? t('cli.connect.outsideSaved', { address: endpointText(options.outside) }) : t('cli.connect.outsideForgotten'));
    } catch (error) {
      deps.out(`hestia: ${t('cli.connect.outsideNotSaved', { reason: error instanceof Error ? error.message : String(error) })}`);
      return 1;
    }
  }
  // A pasted key: ssh-authorize's --public-key, no QR code.
  if (options.publicKey !== null) return (await sshAuthorize(['--public-key', options.publicKey], deps)).exitCode;

  // The two ways in, checked and said (docs/plans/connect-flow.md stage 4):
  // the installer's last step, where nothing is shown to scan yet.
  if (options.check) return checkRoads(options, deps);

  // The URL half: this backend's address and a pairing code.
  let urlHalf: { backendUrl: string; code: string } | null = null;
  let urlProblem: string | null = null;
  const backendUrl = options.url ? pairBackendUrl(options.url) : null;
  if (!options.urlHalf) { /* --no-url: the SSH half alone, nothing said */ }
  else if (!options.url) urlProblem = t('cli.connect.noUrl');
  else if (!backendUrl) urlProblem = t('cli.connect.badUrl', { url: options.url });
  else {
    const issued = await deps.newPairingCode();
    if (issued) urlHalf = { backendUrl, code: issued.code };
    else urlProblem = t('cli.connect.noApi');
  }

  // The SSH half: only with a person here to say y, and a listener that lives on.
  let session: AuthorizeSession | null = null;
  let sshProblem: string | null = null;
  // A request over SSH takes the URL half's code back: one QR code, one phone.
  let cameOverSsh = false;
  if (!options.ssh) { /* --no-ssh: the URL half alone, nothing said */ }
  else if (!options.wait) sshProblem = t('cli.connect.sshNoWait');
  else {
    const pre = await sshPreflight({ addresses: options.addresses, sshPort: options.sshPort }, deps, MAX_ADDRESSES);
    if (!pre.ok) sshProblem = pre.problem;
    else {
      const ready = { ...pre.ready, fingerprints: pre.ready.fingerprints.slice(0, MAX_HOST_KEYS) };
      const opened = await openAuthorizeSession(ready, 180, deps, {
        received: () => {
          cameOverSsh = true;
          deps.status('');
          if (urlHalf) void deps.cancelPairingCode(urlHalf.code).catch(() => {});
        },
      });
      if ('problem' in opened) sshProblem = opened.problem;
      else session = opened;
    }
  }

  try {
    if (!urlHalf && !session) {
      // Neither way in at all: only this machine can use it, and how to open one.
      if (options.urlHalf && options.ssh && options.wait) deps.out(noRoadText(deps));
      else deps.out(`hestia: ${t('cli.connect.noRoute')}`);
      if (urlProblem) deps.out(`  ${t('cli.connect.urlProblem', { reason: urlProblem })}`);
      if (sshProblem) deps.out(`  ${t('cli.connect.sshProblem', { reason: sshProblem })}`);
      return 1;
    }

    // The scan text, not a hestia:// link: any app may register that scheme
    // and would then get the code and the SSH secrets (contract/connect.ts).
    let link = connectScanText({ url: urlHalf, ssh: session?.link ?? null } satisfies ConnectLink);
    // Two host keys and two addresses fit; a long DNS name can still push it over.
    if (session && link.length > LINK_LIMIT && session.link.addresses.length > 1) {
      session.link.addresses = session.link.addresses.slice(0, 1);
      link = connectScanText({ url: urlHalf, ssh: session.link });
    }
    const webLink = urlHalf ? webPairingLink(deps.frontendOrigin, urlHalf.backendUrl, urlHalf.code) : null;
    // The QR code holds the first kind asked for; the web link only ever has the URL half.
    const qrLink = options.kinds[0] === 'web' && webLink ? webLink : link;
    const qr = terminalQr(qrLink, { color: deps.interactive });
    const routes = [
      urlHalf ? t('cli.connect.viaUrl', { url: urlHalf.backendUrl }) : null,
      session ? t('cli.connect.viaSsh') : null,
    ].filter(Boolean).join(t('cli.connect.routeSeparator'));
    deps.out([
      '',
      `  ${t('cli.connect.scan')}`,
      '',
      ...qr,
      '',
      `  ${t('cli.connect.validFor')}`,
      ...(options.kinds.includes('app') || !webLink ? [`  ${t('cli.connect.orPaste')}${link}`] : []),
      ...(options.kinds.includes('web') && webLink ? [`  ${t('cli.connect.orBrowser')}${webLink}`] : []),
      // Which ways the QR code holds, and why one is missing: asked for
      // only; when neither works it
      // says so above instead.
      ...(options.verbose ? [`  ${t('cli.connect.routes', { host: deps.hostName, routes })}`] : []),
      // No address on the tailnet: a device comes in over SSH, and away from home only with a way in from outside.
      ...(!urlHalf && session && options.urlHalf ? [`  ${t('cli.connect.road.sshOnly')}`] : []),
      ...(options.verbose && options.ssh && sshProblem ? [`  ${t('cli.connect.sshSkipped', { reason: sshProblem.split('\n')[0]! })}`] : []),
      ...(options.verbose && urlProblem ? [`  ${t('cli.connect.urlSkipped', { reason: urlProblem })}`] : []),
      ...(deps.columns !== undefined && deps.columns < qrWidth(qr) ? [`  ${t('cli.connect.narrow')}`] : []),
    ].join('\n'));

    if (!options.wait || !deps.interactive) return 0;
    deps.out('');
    return await waitForPhone(urlHalf?.code ?? null, session, () => cameOverSsh, deps);
  } finally {
    session?.close();
    await session?.cleanup();
  }
}

/** Until a phone comes in by either half (or time is up), then the one line, and the chance to take it back. */
async function waitForPhone(code: string | null, session: AuthorizeSession | null, cameOverSsh: () => boolean, deps: ConnectDeps): Promise<number> {
  let sessionResult: AuthorizeResult | null = null;
  void session?.finished.then((result) => { sessionResult = result; });
  const deadline = deps.now().getTime() + 180_000;
  // Waiting on the QR code's pairing code, and the SSH half at the same time.
  while (!cameOverSsh()) {
    if (code) {
      const state = await deps.pairingStatus(code);
      if (state?.status === 'used') {
        deps.status('');
        return finish(code, state.device, deps);
      }
      if (state?.status === 'expired' && !cameOverSsh()) break;
      if (state?.status === 'pending') deps.status(t('cli.connect.waiting', { left: clock(state.expiresInMs) }));
    } else {
      deps.status(t('cli.connect.waiting', { left: clock(deadline - deps.now().getTime()) }));
    }
    if (sessionResult || (!code && deps.now().getTime() >= deadline)) break;
    await deps.sleep(1000);
  }
  deps.status('');
  if (!cameOverSsh()) {
    deps.out(`  ${t('cli.connect.expired', { command: deps.commandName })}`);
    return 1;
  }
  // Over SSH: the question was asked here; the phone was given a new code with the answer.
  const result = await session!.finished;
  if (result.kind !== 'done') {
    if (result.kind === 'interrupted') deps.out(t('cli.sshAuthorize.interrupted'));
    return 1;
  }
  if (!result.pairingCode) return 0;
  for (;;) {
    const state = await deps.pairingStatus(result.pairingCode);
    if (state?.status === 'used') return finish(result.pairingCode, state.device, deps);
    if (!state || state.status === 'expired') {
      deps.out(`  ${t('cli.connect.expired', { command: deps.commandName })}`);
      return 1;
    }
    await deps.sleep(1000);
  }
}

/** The one line, and a minute to take that login back (someone else scanned it). */
async function finish(code: string, device: string | null, deps: ConnectDeps): Promise<number> {
  deps.out(`  ${t('cli.connect.connected', { device: device ?? t('cli.pair.unknownDevice'), host: deps.hostName })}`);
  const answer = await deps.ask(`  ${t('cli.connect.revokeAsk')}`, 60_000).catch(() => '');
  if (answer.trim().toLowerCase() !== 'r') return 0;
  const revoked = await deps.revokePairing(code).catch(() => false);
  deps.out(`  ${revoked ? t('cli.connect.revoked') : t('cli.pair.revokeMissing')}`);
  return 0;
}

/** Neither way in: only this machine (said for a Mac, which is also where Hestia is used), and the two ways to open one. */
function noRoadText(deps: ConnectDeps): string {
  return deps.remoteLoginSetting ? t('cli.connect.road.noneMac') : t('cli.connect.road.none');
}

/**
 * --check: whether other devices have a way in — the address on the
 * tailnet, sshd answering — said in a few lines. 0 with at least one, 1
 * with none. Opens nothing.
 */
async function checkRoads(options: Options, deps: ConnectDeps): Promise<number> {
  const url = options.url ? pairBackendUrl(options.url) : null;
  const ssh = (await sshPreflight({ addresses: options.addresses, sshPort: options.sshPort }, { ...deps, interactive: true }, MAX_ADDRESSES)).ok;
  if (url && ssh) return 0;
  if (url) return 0;
  if (ssh) {
    deps.out(`  ${t('cli.connect.road.sshOnly')}`);
    deps.out(`  ${t('cli.connect.road.sshOnlyNext', { command: deps.commandName })}`);
    return 0;
  }
  deps.out(noRoadText(deps));
  return 1;
}
