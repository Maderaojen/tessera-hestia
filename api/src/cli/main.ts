#!/usr/bin/env node
// hestia — the app's command for this machine's terminal.
//
//   hestia open [dir] [--claude|--codex|--agy] [--project NAME] [--no-attach]
//   hestia connect [--url URL] [--no-ssh | --no-url] …   (see connect.ts: pair and ssh-authorize in one QR code)
//   hestia web [--no-open]                                (see web.ts: this host's Hestia in this machine's browser)
//   hestia agent (find|new|tell|read|status|review|stop|done) …   (see agent.ts: an agent directing another)
//   hestia delegate …, session …, conversation show …   (the old names of agent's, see help.ts)
//   hestia folder-access [--no-wait]                      (see folderAccess.ts: macOS's Full Disk Access)
//
// Not in --help, kept for the installer and older habits (help.ts):
//   hestia pair [--url BACKEND_URL] [--link web|app|both] [--no-wait] [--json]
//   hestia ssh-authorize [--address HOST]… [--public-key KEY] (see sshAuthorize.ts)
//
// Opens a tmux for the project the directory (default: here) belongs to,
// registered with the app so it shows up on the phone too, and attaches to
// it. The project is the one whose path is closest to the directory; with
// none, a new one is made (named after the folder unless --project says
// otherwise), asking first when there's a terminal to ask in. A CLI flag
// has the app start that CLI in it — started by hand inside the tmux
// instead, the app can't follow its conversation.
//
// `pair` shows a QR code (and the link in it) that logs a phone in to this
// backend without typing the password: the app's add-host form with this
// backend's address and a one-use pairing code good for three minutes (see
// auth/pairing.ts's issuePairingCode). In a terminal it then waits for the code to
// be used and says which device used it, offering to take that login back
// (--no-wait just prints and exits). The address is --url, else
// HESTIA_PUBLIC_URL from the API's .env (scripts/install.sh writes
// it once Tailscale serves the API), checked like the frontend's add-host
// form checks it (pairLink.ts pairBackendUrl). --link (default HESTIA_PAIR_LINK, else
// app) picks the web frontend's link, the native app's hestia:// deep link,
// or both; the QR code holds the first (contract/pairing.ts).
//
// It talks to the API on this machine (HOST/PORT from the API's .env) with
// the token the API writes at
// start (see auth/index.ts's issueLocalToolToken).
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { childEnv } from '../programs/child-env.js';
import { COMMAND_NAME, DEFAULT_FRONTEND_ORIGIN, HOST, LOCAL_TOOL_TOKEN_PATH, localApiOrigin, PORT, SSH_OUTSIDE_PATH } from '../config.js';
import { writeOutsideAddress } from '../ssh-access/outsideAddress.js';
import { hostPlatform } from '../host-platform/index.js';
import { agentCommand, readTicketWorkspace } from './agent.js';
import { attachCommand } from './attach.js';
import { conversationCommand } from './conversation.js';
import { sessionCommand } from './session.js';
import { callModuleCli, moduleCommand } from './modules.js';
import { folderAccessCommand } from './folderAccess.js';
import { installedServiceName } from '../host-platform/shared.js';
import { defaultTmuxName, delegateCommand, fileReader } from './delegate.js';
import { frontendOrigin, pairBackendUrl, pairingLinks, pairLinkKinds } from '../device-joining/pairLink.js';
import { phoneReachHint } from './pairLink.js';
import { projectsOfFolder, type ProjectFoldersLike } from '../contract/projectFolders.js';
import { shortHostName } from '../contract/hosts.js';
import { connect } from './connect.js';
import { localApi, type LocalApiInit } from './localApi.js';
import { reportTokenCommand } from './reportToken.js';
import { webCommand } from './web.js';
import { openInBrowser } from '../host-platform/browser.js';
import { hestiaUsage, PAIR_USAGE } from './help.js';
import type { PairCodeJson, PairingCodeRequest, PairingCodeResponse, PairingCodeStatus } from '../contract/pairing.js';
import type { RemoteControlResponse, RemoteControlUpdate } from '../contract/remoteControl.js';
import type { SshAccessInfo } from '../contract/sshAccess.js';
import { sshAuthorize, type SshAuthorizeDeps } from './sshAuthorize.js';
import { terminalQr } from './terminalQr.js';
import { ensureRemoteControl as askRemoteControl } from './remoteControlAsk.js';
import { usageNamed } from './usage.js';
import { hostSshDeps } from '../ssh-access/hostSshDeps.js';
import { currentLocale, localeFromEnv, setDefaultLocale, t } from '../i18n/index.js';

// The command speaks the terminal's language (HESTIA_LOCALE, else LANG…),
// and asks the API to answer in it too.
setDefaultLocale(localeFromEnv());

type Project = ProjectFoldersLike & { name: string };
type Session = { id: string; tmuxName: string; tmuxSocket?: string | null };

const CLI_FLAGS: Record<string, string> = {
  '--claude': 'native:claude',
  '--codex': 'native:codex',
  '--agy': 'native:agy',
};

const USAGE = hestiaUsage(COMMAND_NAME);

// A code for another device: `connect`, `pair` and `ssh-authorize` (routes/auth.ts).
const REMOTE_PAIRING: PairingCodeRequest = { scope: 'remote' };

function fail(message: string): never {
  console.error(`hestia: ${message}`);
  process.exit(1);
}

const API_ORIGIN = localApiOrigin(HOST, PORT);

// This install's API with the given token (localApi.ts).
const apiWith = (token: string | null) => localApi({ origin: API_ORIGIN, token, locale: currentLocale, fail });
const api = <T>(token: string, route: string, init?: LocalApiInit): Promise<T> => apiWith(token).call<T>(route, init);

async function localToolToken(): Promise<string> {
  return (await readFile(LOCAL_TOOL_TOKEN_PATH, 'utf8').catch(() => fail(`no token at ${LOCAL_TOOL_TOKEN_PATH} — is the API running?`))).trim();
}

// Colors only for a terminal, and never with NO_COLOR (https://no-color.org).
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (text: string) => (COLOR ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = paint('1');
const dim = paint('2');
const cyan = paint('36');
const green = paint('32');
const yellow = paint('33');

function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// Until the code is used or expires, the countdown on one line; then who
// used it, and the chance to take that login back.
async function waitForPairing(token: string, code: string): Promise<void> {
  const status = () => api<PairingCodeStatus>(token, '/auth/pairing-code/status', { method: 'POST', body: { code } });
  let state = await status();
  while (state.status === 'pending') {
    process.stdout.write(`\r\x1b[2K  ${dim(t('cli.pair.waiting', { left: clock(state.expiresInMs) }))}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    state = await status();
  }
  process.stdout.write('\r\x1b[2K');
  if (state.status === 'expired') {
    console.log(`  ${yellow(t('cli.pair.expired'))}${t('cli.pair.expiredAgain', { command: COMMAND_NAME })}`);
    return;
  }
  const at = new Date(state.usedAt).toLocaleTimeString(currentLocale(), { hour12: false });
  console.log(`  ${green(t('cli.pair.paired'))}${t('cli.pair.pairedDevice', { device: bold(state.device ?? t('cli.pair.unknownDevice')), at })}`);
  if (!process.stdin.isTTY) return;
  // Ctrl-D at the prompt is the same as Enter.
  const answer = await ask(`  ${dim(t('cli.pair.revokeAsk'))}`).catch(() => '');
  if (answer.toLowerCase() !== 'r') return;
  const { revoked } = await api<{ revoked: boolean }>(token, '/auth/pairing-code/revoke', { method: 'POST', body: { code } });
  console.log(revoked ? `  ${green(t('cli.pair.revoked'))}${t('cli.pair.revokedDetail')}` : `  ${yellow(t('cli.pair.revokeMissing'))}`);
}

async function pair(args: string[]): Promise<void> {
  let url = process.env.HESTIA_PUBLIC_URL;
  let urlSource = t('cli.pair.urlFromEnv');
  let linkChoice = process.env.HESTIA_PAIR_LINK;
  let linkSource = 'HESTIA_PAIR_LINK';
  let wait = true;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') json = true;
    else if (args[i] === '--url') { url = args[++i] ?? fail('--url needs an address'); urlSource = '--url'; }
    else if (args[i] === '--link') { linkChoice = args[++i] ?? fail('--link needs web, app or both'); linkSource = '--link'; }
    else if (args[i] === '--no-wait') wait = false;
    else fail(`unknown option ${args[i]}\n${usageNamed(PAIR_USAGE, COMMAND_NAME)}`);
  }
  // --json: the code alone, for a program on the other end of an SSH
  // session (the app installing Hestia here): no address needed, nothing waited for.
  if (json) {
    const token = await localToolToken();
    // The program that asks is the device that installed Hestia here over
    // SSH to control it: it can only use
    // the code with remote control on, so this turns it on, as `connect`'s
    // yes does. Someone with a shell here as this user can do that anyway.
    await ensureRemoteControl(token, 'turnOn');
    const { code, expiresInMs } = await api<PairingCodeResponse>(token, '/auth/pairing-code', { method: 'POST', body: REMOTE_PAIRING });
    const out: PairCodeJson = { v: 1, code, expiresInMs, port: PORT, name: COMMAND_NAME };
    console.log(JSON.stringify(out));
    return;
  }
  const kinds = pairLinkKinds(linkChoice) ?? fail(`${linkSource} must be web, app or both (got ${JSON.stringify(linkChoice)})`);
  if (!url) fail(t('cli.pair.noUrl'));
  const backendUrl = pairBackendUrl(url)
    ?? fail(t('cli.pair.badUrl', { source: urlSource, url }));
  const token = await localToolToken();
  if (!(await ensureRemoteControl(token, 'ask'))) process.exit(1);
  const { code, expiresInMs } = await api<PairingCodeResponse>(token, '/auth/pairing-code', { method: 'POST', body: REMOTE_PAIRING });
  const links = pairingLinks(kinds, frontendOrigin(process.env.CORS_ALLOWED_ORIGINS, DEFAULT_FRONTEND_ORIGIN), backendUrl, code);
  const link = links[0]!.link;
  const qr = terminalQr(link, { color: Boolean(process.stdout.isTTY) });
  const minutes = Math.round(expiresInMs / 60_000);
  console.log([
    `${t('cli.pair.backend')}${cyan(backendUrl)}${dim(t('cli.pair.backendSource', { source: urlSource }))}`,
    '',
    bold(t('cli.pair.scan')),
    '',
    ...qr,
    '',
    ...links.map((each) => `${dim(t(each.kind === 'app' ? 'cli.pair.openInApp' : 'cli.pair.openInBrowser'))}${cyan(each.link)}`),
    '',
    dim(t('format.text.bullet', { text: phoneReachHint(backendUrl) })),
    dim(t('cli.pair.validFor', { minutes, command: COMMAND_NAME })),
    dim(t('cli.pair.secret')),
    dim(t('cli.pair.ssh')),
  ].map((line) => (line ? `  ${line}` : line)).join('\n'));
  if (wait && process.stdout.isTTY) {
    console.log('');
    await waitForPairing(token, code);
  }
}

// 遠端控制 for the commands that pair another device (remoteControlAsk.ts).
async function ensureRemoteControl(token: string | null, mode: 'ask' | 'turnOn'): Promise<boolean> {
  if (!token) return true;
  const remote = apiWith(token);
  return askRemoteControl({
    read: () => remote.tryCall<RemoteControlResponse>('/remote-control'),
    turnOn: () => remote.tryCall<RemoteControlResponse>('/remote-control', { method: 'PUT', body: { on: true } satisfies RemoteControlUpdate }),
    interactive: Boolean(process.stdin.isTTY),
    ask,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    commandName: COMMAND_NAME,
    user: os.userInfo().username,
    sayAway: process.env.HESTIA_AWAY_SAID !== '1',
    paint: { question: bold, done: green },
  }, mode);
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

// Where the new tmux goes: a project id, or a name to find or create.
async function chooseProject(projects: Project[], directory: string, named: string | null): Promise<{ projectId: string } | { projectName: string }> {
  if (named) return { projectName: named };
  const matches = projectsOfFolder(projects, path.resolve(directory));
  if (matches.length === 1) return { projectId: matches[0]!.id };
  const folderName = path.basename(directory);
  if (!process.stdin.isTTY) {
    if (matches.length > 1) fail(`more than one project has this path (${matches.map((p) => p.name).join(', ')}); pick one with --project`);
    return { projectName: folderName };
  }
  if (matches.length > 1) {
    console.log(t('cli.open.manyProjects'));
    matches.forEach((project, index) => console.log(`  ${index + 1}. ${project.name}`));
    const picked = Number(await ask(t('cli.open.pick')));
    const project = matches[picked - 1];
    if (!project) fail('no such choice');
    return { projectId: project.id };
  }
  const answer = await ask(t('cli.open.newProject', { folder: folderName }));
  return { projectName: answer || folderName };
}

async function open(args: string[]): Promise<void> {
  let dir: string | null = null;
  let profileId: string | null = null;
  let named: string | null = null;
  let attach = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg in CLI_FLAGS) profileId = CLI_FLAGS[arg]!;
    else if (arg === '--project') named = args[++i] ?? fail('--project needs a name');
    else if (arg === '--no-attach') attach = false;
    else if (arg.startsWith('-')) fail(`unknown option ${arg}\n${USAGE}`);
    else dir = arg;
  }
  const directory = await realpath(path.resolve(dir ?? process.cwd())).catch(() => fail(`no such directory: ${dir}`));
  const token = await localToolToken();

  const { projects } = await api<{ projects: Project[] }>(token, '/projects');
  const target = await chooseProject(projects, directory, named);
  const session = await api<Session>(token, '/sessions', { method: 'POST', body: { cwd: directory, ...target } });
  if (profileId) await api(token, `/sessions/${session.id}/launch`, { method: 'POST', body: { profileId } });

  const projectName = 'projectName' in target ? target.projectName : projects.find((p) => p.id === target.projectId)?.name;
  console.log(t('cli.open.opened', { tmux: session.tmuxName, project: projectName }));
  if (!attach) return;
  const { command, env } = attachCommand(session, childEnv());
  process.exit(spawnSync('tmux', command, { stdio: 'inherit', env }).status ?? 0);
}

// Ctrl-C at the y/N question: the same as Ctrl-C anywhere else in the run.
async function confirm(question: string, signal: AbortSignal): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => process.kill(process.pid, 'SIGINT'));
  try {
    return (await rl.question(question, { signal })).trim().toLowerCase() === 'y';
  } catch {
    process.stdout.write('\n');
    return false;
  } finally {
    rl.close();
  }
}

// The local tool token, or null when the API hasn't written one (not running).
async function optionalToolToken(): Promise<string | null> {
  return (await readFile(LOCAL_TOOL_TOKEN_PATH, 'utf8').catch(() => '')).trim() || null;
}

// A POST to this install's API that answers null instead of exiting: ssh-authorize, connect and web carry on without it.
const tryApi = <T>(token: string | null, route: string, body?: unknown): Promise<T | null> => apiWith(token).tryCall<T>(route, { method: 'POST', body });

// The API's SSH listener (ssh-forward/listener.ts), as the API says: only it
// knows whether it got the port. Null from an API that is down or older.
async function askForwardPort(token: string | null): Promise<number | null> {
  const info = await apiWith(token).tryCall<SshAccessInfo>('/ssh-access/device');
  return typeof info?.forwardPort === 'number' ? info.forwardPort : null;
}

// ssh-authorize's (and connect's) world: this machine's (hostSshDeps), and the terminal.
function sshDeps(issuePairingCode: () => Promise<string | null>, forwardPort: number | null): SshAuthorizeDeps {
  return {
    ...hostSshDeps(),
    forwardPort: () => forwardPort,
    out: (line) => console.log(line),
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    confirm,
    issuePairingCode,
    onInterrupt: (cleanup) => {
      const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
      for (const signal of signals) process.on(signal, cleanup);
      return () => { for (const signal of signals) process.off(signal, cleanup); };
    },
  };
}

async function sshAuthorizeCommand(args: string[]): Promise<void> {
  let token: string | null = null;
  if (!args.some((arg) => arg === '--help' || arg === '-h') && !(await ensureRemoteControl(await optionalToolToken(), 'ask'))) process.exit(1);
  const outcome = await sshAuthorize(args, sshDeps(async () => {
    token = await optionalToolToken();
    return (await tryApi<PairingCodeResponse>(token, '/auth/pairing-code', REMOTE_PAIRING))?.code ?? null;
  }, await askForwardPort(await optionalToolToken())));
  // Then like `hestia pair`: who used the code, and the chance to take it back.
  if (outcome.pairingCode && token && process.stdout.isTTY) {
    console.log('');
    await waitForPairing(token, outcome.pairingCode);
  }
  process.exit(outcome.exitCode);
}

// Asks once, with a time limit; '' on Enter, Ctrl-D or when time is up.
async function askWithin(question: string, timeoutMs: number): Promise<string> {
  if (!process.stdin.isTTY) return '';
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const timer = setTimeout(() => rl.close(), timeoutMs);
  try {
    return await rl.question(question);
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
    rl.close();
  }
}

// Options that pair nothing: no need for remote control to be on.
const CONNECT_WITHOUT_PAIRING = new Set(['--help', '-h', '--check', '--public-key']);

async function connectCommand(args: string[]): Promise<void> {
  const token = await optionalToolToken();
  if (!args.some((arg) => CONNECT_WITHOUT_PAIRING.has(arg)) && !(await ensureRemoteControl(token, 'ask'))) process.exit(1);
  const code = await connect(args, {
    ...sshDeps(async () => (await tryApi<PairingCodeResponse>(token, '/auth/pairing-code', REMOTE_PAIRING))?.code ?? null, await askForwardPort(token)),
    saveOutsideAddress: (endpoint) => writeOutsideAddress(SSH_OUTSIDE_PATH, endpoint),
    envUrl: process.env.HESTIA_PUBLIC_URL,
    envLinkKind: process.env.HESTIA_PAIR_LINK,
    frontendOrigin: frontendOrigin(process.env.CORS_ALLOWED_ORIGINS, DEFAULT_FRONTEND_ORIGIN),
    hostName: shortHostName(os.hostname()),
    newPairingCode: () => tryApi<PairingCodeResponse>(token, '/auth/pairing-code', REMOTE_PAIRING),
    pairingStatus: (each) => tryApi<PairingCodeStatus>(token, '/auth/pairing-code/status', { code: each }),
    cancelPairingCode: async (each) => { await tryApi(token, '/auth/pairing-code/cancel', { code: each }); },
    revokePairing: async (each) => (await tryApi<{ revoked: boolean }>(token, '/auth/pairing-code/revoke', { code: each }))?.revoked ?? false,
    status: (line) => process.stdout.write(line ? `\r\x1b[2K  ${dim(line)}` : '\r\x1b[2K'),
    ask: askWithin,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    columns: process.stdout.isTTY ? process.stdout.columns : undefined,
  });
  process.exit(code);
}

// `hestia web` (web.ts): this host's Hestia in this machine's browser, signed in.
async function webPagesCommand(args: string[]): Promise<void> {
  const token = await optionalToolToken();
  const code = await webCommand(args, {
    origin: API_ORIGIN,
    commandName: COMMAND_NAME,
    servesPages: async () => {
      const res = await fetch(`${API_ORIGIN}/`).catch(() => null);
      if (!res) return null;
      await res.body?.cancel();
      return res.ok && (res.headers.get('content-type') ?? '').includes('text/html');
    },
    // This computer's own browser: a login that keeps working with remote control off.
    newPairingCode: () => tryApi<PairingCodeResponse>(token, '/auth/pairing-code', { scope: 'local' } satisfies PairingCodeRequest),
    openBrowser: (url) => openInBrowser(url),
    remoteSession: Boolean(process.env.SSH_CONNECTION),
    print: (line) => console.log(line),
    error: (line) => console.error(`${COMMAND_NAME}: ${line}`),
  });
  process.exit(code);
}

const [command, ...rest] = process.argv.slice(2);
if (command === '--help' || command === '-h' || command === 'help') console.log(USAGE);
else if (command === 'open') await open(rest);
else if (command === 'pair') await pair(rest);
else if (command === 'ssh-authorize') await sshAuthorizeCommand(rest);
else if (command === 'connect') await connectCommand(rest);
else if (command === 'web') await webPagesCommand(rest);
else if (command === 'delegate') {
  const token = await localToolToken();
  await delegateCommand(rest, {
    api: (route, init) => api(token, route, init),
    fail,
    env: process.env,
    tmuxName: () => defaultTmuxName(process.env),
    readFile: fileReader,
    log: (line) => console.log(line),
  });
} else if (command === 'agent') {
  const token = await localToolToken();
  const tmuxName = () => defaultTmuxName(process.env);
  await agentCommand(rest, {
    api: (route, init) => api(token, route, init),
    fail,
    env: process.env,
    tmuxName,
    readFile: fileReader,
    log: (line) => console.log(line),
    now: () => new Date(),
    commandName: COMMAND_NAME,
    // The ticket's workspace from the ledger module, as `hestia ledger worktree <id>` asks (modules.ts).
    async ticketWorkspace(ticketId) {
      const asked = await callModuleCli('ledger', ['worktree', ticketId, '--json'], { post: apiWith(token).post, tmuxName, cwd: process.cwd() });
      return readTicketWorkspace(asked);
    },
  });
} else if (command === 'conversation') {
  const token = await localToolToken();
  await conversationCommand(rest, {
    api: (route, init) => api(token, route, init),
    fail,
    env: process.env,
    tmuxName: () => defaultTmuxName(process.env),
    now: () => new Date(),
    log: (text) => console.log(text),
  });
} else if (command === 'session') {
  const token = await localToolToken();
  await sessionCommand(rest, {
    api: (route, init) => api(token, route, init),
    tmuxName: () => defaultTmuxName(process.env),
    readFile: fileReader,
    fail,
    log: (text) => console.log(text),
    commandName: COMMAND_NAME,
  });
} else if (command === 'folder-access') {
  const token = await localToolToken();
  await folderAccessCommand(rest, {
    api: (route, init) => api(token, route, init),
    fail,
    log: (line) => console.log(line),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    restartCommand: hostPlatform().service.restartCommand(installedServiceName(process.env)),
  });
} else if (command === 'report-token') {
  const token = await localToolToken();
  await reportTokenCommand(rest, { api: (route, init) => api(token, route, init), fail, log: (line) => console.log(line), cwd: process.cwd(), commandName: COMMAND_NAME });
} else if (command && !command.startsWith('-')) {
  // A module's command (cli/modules.ts): `hestia ledger …`.
  const token = await localToolToken();
  process.exit(await moduleCommand(command, rest, {
    post: apiWith(token).post,
    tmuxName: () => defaultTmuxName(process.env),
    cwd: process.cwd(),
    log: (text) => console.log(text),
    error: (text) => console.error(text),
    noSuchFeature: t('cli.module.missing', { command }),
  }));
} else fail(USAGE);
