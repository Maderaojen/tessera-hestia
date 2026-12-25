import { access, readFile, realpath } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { TAILSCALE_STATUS_SHARE_MS } from '../config.js';
import { sharedReading } from '../host-load/pass-snapshot.js';
import { pathCandidates } from '../programs/command-path.js';
import type { CommandRunner, HostSoftware, TailscaleInstall, TailscaleServeMapping, TailscaleStatus } from './types.js';

// Finding the Tailscale in use the way install.sh does
// (api/scripts/install/platform-*.sh, platform_tailscale_pick), so the
// backend reads the same one the install set `tailscale serve` up on; and
// the one reader of its `tailscale status --json` and `tailscale serve
// status --json`, turned into our own TailscaleStatus and
// TailscaleServeMapping here and nowhere else. That JSON is the CLI's output,
// not a documented API: checked against real samples
// (api/test/fixtures/tailscale/<version>/, test/host-platform-tailscale.test.ts;
// docs/reference/host-platform-caveats.md all.tailscale.serve-cli-json).

/** The file system as the locators look at it; replaced in tests. */
export type TailscaleFiles = {
  exists(file: string): Promise<boolean>;
  read(file: string): Promise<string>;
  realpath(file: string): Promise<string>;
};

const realFiles: TailscaleFiles = {
  exists: (file) => access(file).then(() => true, () => false),
  read: (file) => readFile(file, 'utf8'),
  realpath: (file) => realpath(file),
};

const STATUS_TIMEOUT_MS = 5000;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && !!entry) : [];

/** `tailscale status --json` in our terms; null when it isn't a status at all. */
export function parseTailscaleStatus(json: unknown): TailscaleStatus | null {
  const root = record(json);
  if (!root) return null;
  const self = record(root.Self);
  // This machine's addresses are in Self; the top-level copy is the same list.
  const ips = strings(self?.TailscaleIPs ?? root.TailscaleIPs);
  const dnsName = typeof self?.DNSName === 'string' && self.DNSName ? self.DNSName.replace(/\.$/, '') : null;
  const version = typeof root.Version === 'string' ? /\d+\.\d+\.\d+/.exec(root.Version)?.[0] ?? null : null;
  return {
    backendState: typeof root.BackendState === 'string' ? root.BackendState : '',
    version,
    dnsName,
    ipv4: ips.filter((ip) => net.isIPv4(ip)),
    ipv6: ips.filter((ip) => net.isIPv6(ip)),
    certDomains: strings(root.CertDomains),
  };
}

/** What `cli` answers to `status --json`; null when it doesn't answer. */
async function statusOutput(run: CommandRunner, cli: readonly string[]): Promise<string | null> {
  try {
    return await run(cli[0]!, [...cli.slice(1), 'status', '--json'], { timeoutMs: STATUS_TIMEOUT_MS });
  } catch {
    return null;
  }
}

function statusFrom(output: string): TailscaleStatus | null {
  try {
    return parseTailscaleStatus(JSON.parse(output));
  } catch {
    return null;
  }
}

/** Asks `cli` (a TailscaleInstall's) for its status; null when it doesn't answer or the answer can't be read. */
export async function readTailscaleStatus(run: CommandRunner, cli: readonly string[]): Promise<TailscaleStatus | null> {
  const output = await statusOutput(run, cli);
  return output === null ? null : statusFrom(output);
}

/**
 * `tailscale serve status --json`: every TCP port served over HTTPS, with
 * its web handler's "/" proxy. A port served as raw TCP (no HTTPS) is
 * listed too, with `proxy: null`.
 */
export function parseServeStatus(json: unknown): TailscaleServeMapping[] {
  const root = record(json);
  if (!root) return [];
  const web = record(root.Web) ?? {};
  const byPort = new Map<number, TailscaleServeMapping>();
  for (const [key, value] of Object.entries(web)) {
    const match = /^(.+):(\d+)$/.exec(key);
    if (!match) continue;
    const handler = record(record(record(value)?.Handlers)?.['/']);
    const proxy = typeof handler?.Proxy === 'string' ? handler.Proxy : null;
    byPort.set(Number(match[2]), { httpsPort: Number(match[2]), host: match[1]!, proxy });
  }
  for (const port of Object.keys(record(root.TCP) ?? {})) {
    const number = Number(port);
    if (Number.isInteger(number) && !byPort.has(number)) byPort.set(number, { httpsPort: number, host: '', proxy: null });
  }
  return [...byPort.values()].sort((a, b) => a.httpsPort - b.httpsPort);
}

/** Asks `cli` what it serves; null when it doesn't answer or the answer can't be read. */
export async function readTailscaleServe(run: CommandRunner, cli: readonly string[]): Promise<TailscaleServeMapping[] | null> {
  try {
    return parseServeStatus(JSON.parse(await run(cli[0]!, [...cli.slice(1), 'serve', 'status', '--json'], { timeoutMs: STATUS_TIMEOUT_MS })));
  } catch {
    return null;
  }
}

/** A Tailscale found, with what its `status --json` answered while it was being found. */
type Found = { install: TailscaleInstall; output: string };

/**
 * HostSoftware over a way to find the Tailscale in use (Q-T1282). Finding
 * it already asks its `status --json`, so that answer is the first status;
 * the one found is remembered and only looked for again when its status
 * stops answering (or none was found). A status read is shared by every
 * reader asking while it runs and for TAILSCALE_STATUS_SHARE_MS after
 * (sharedReading): the host status, dev servers and SSH access each ask on
 * the same beat.
 */
function hostSoftware(run: CommandRunner, find: () => Promise<Found | null>): HostSoftware {
  let known: TailscaleInstall | null = null;
  const status = sharedReading(async (): Promise<TailscaleStatus | null> => {
    if (known) {
      const output = await statusOutput(run, known.cli);
      if (output !== null) return statusFrom(output);
      known = null;
    }
    const found = await find().catch(() => null);
    known = found?.install ?? null;
    return found ? statusFrom(found.output) : null;
  }, TAILSCALE_STATUS_SHARE_MS);
  const tailscale = async (): Promise<TailscaleInstall | null> => {
    if (!known) await status.get();
    return known;
  };
  return {
    tailscale,
    tailscaleStatus: () => status.get(),
    async tailscaleServe() {
      const install = await tailscale().catch(() => null);
      return install ? readTailscaleServe(run, install.cli) : null;
    },
  };
}

/**
 * Linux: the system's `tailscale` when it answers this user, else this
 * user's own in ~/.local/bin, run as a user service on its own socket —
 * the one install.sh installs, or one set up the same way by hand (its
 * unit's ExecStart runs ~/.local/bin/tailscaled). install.sh updates
 * either without root.
 */
export function linuxTailscale(deps: { run: CommandRunner; files?: TailscaleFiles; home?: string; env?: NodeJS.ProcessEnv }): HostSoftware {
  const files = deps.files ?? realFiles;
  const home = deps.home ?? os.homedir();
  const env = deps.env ?? process.env;
  return hostSoftware(deps.run, async (): Promise<Found | null> => {
    const system = await statusOutput(deps.run, ['tailscale']);
    if (system !== null) return { install: { cli: ['tailscale'], source: 'package' }, output: system };
    const bin = path.join(home, '.local', 'bin', 'tailscale');
    const unit = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd', 'user', 'tailscaled.service');
    const daemons = [path.join(home, '.local', 'bin', 'tailscaled'), '%h/.local/bin/tailscaled'];
    const ours = await files.read(unit).then(
      (text) => text.split('\n').some((line) => line.startsWith('ExecStart=') && daemons.some((daemon) => line.includes(daemon))),
      () => false,
    );
    if (!ours || !(await files.exists(bin))) return null;
    const runtime = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`;
    const cli = [bin, `--socket=${path.join(runtime, 'tailscale', 'tailscaled.sock')}`];
    const output = await statusOutput(deps.run, cli);
    return output === null ? null : { install: { cli, source: 'hestia' }, output };
  });
}

/** Where the Tailscale app keeps its CLI (install.sh's TS_MAC_APP_CLI). */
export const MAC_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

/**
 * macOS: `tailscale` on the PATH (the app's own shim, or Homebrew's), else
 * the app's CLI. Homebrew's is told apart by where it really lives.
 */
export function darwinTailscale(deps: { run: CommandRunner; files?: TailscaleFiles; path?: string }): HostSoftware {
  const files = deps.files ?? realFiles;
  const searchPath = deps.path ?? process.env.PATH ?? '';
  return hostSoftware(deps.run, async (): Promise<Found | null> => {
    const onPath = await firstOnPath(files, searchPath, 'tailscale');
    for (const cli of [onPath, MAC_APP_CLI]) {
      if (!cli || !(await files.exists(cli))) continue;
      const output = await statusOutput(deps.run, [cli]);
      if (output === null) continue;
      const real = await files.realpath(cli).catch(() => cli);
      const homebrew = real.includes('/Cellar/') || real.startsWith('/opt/homebrew/');
      return { install: { cli: [cli], source: homebrew ? 'homebrew' : 'app' }, output };
    }
    return null;
  });
}

async function firstOnPath(files: TailscaleFiles, searchPath: string, name: string): Promise<string | null> {
  for (const candidate of pathCandidates(name, searchPath)) {
    if (await files.exists(candidate)) return candidate;
  }
  return null;
}
