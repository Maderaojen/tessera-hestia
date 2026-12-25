import { spawn } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RELEASE_DOWNLOAD_BASE } from '../../contract/publicRepo.js';
import { compareReleaseVersions, RELEASE_VERSION, type HostInstallReport, type HostUninstallStarted, type HostUpgradeAnswer, type HostUpgradeStatus } from '../../contract/hostInstall.js';

/** Where the release files are, beside the one-line installer (contract/publicRepo.ts; HESTIA_UPGRADE_BASE overrides it: a mirror, the tests). */
export { RELEASE_DOWNLOAD_BASE };
/** An upgrade still not done after this long is taken as failed. */
export const UPGRADE_LIMIT_MS = 30 * 60_000;

/** What the report and the removal read; tests hand in a fake install. */
export type HostInstallDeps = {
  /** This install's scripts/install.sh. */
  installScript: string;
  stateDir: string;
  version: string;
  env: NodeJS.ProcessEnv;
  home: string;
  /** Starts the removal or the upgrade outside this process (both stop the service running us). */
  /** Runs detached with `env`: the module's, without Hestia's login secrets (ModuleHost programs.env). */
  start(command: string, args: string[], log: string, env: NodeJS.ProcessEnv): void;
  /** Downloads one release file; rejects when it can't. */
  download(url: string): Promise<Buffer>;
  now(): number;
};

export type HostInstall = {
  report(): HostInstallReport;
  /** null when this install isn't one the app may remove. */
  uninstall(): HostUninstallStarted | null;
  /** null when this install isn't one the app may upgrade. */
  upgrade(atLeast: string): Promise<HostUpgradeAnswer | null>;
  upgradeStatus(): HostUpgradeStatus;
};

function readTrimmed(file: string): string | null {
  try {
    const text = readFileSync(file, 'utf8').trim();
    return text || null;
  } catch {
    return null;
  }
}

// A release's tag, as .hestia-release holds it: always with its v.
const isReleaseTag = (text: string) => text.startsWith('v') && RELEASE_VERSION.test(text);

export function createHostInstall(deps: HostInstallDeps): HostInstall {
  const programDir = path.dirname(path.dirname(deps.installScript));
  const short = (p: string) => (p === deps.home || p.startsWith(`${deps.home}/`) ? `~${p.slice(deps.home.length)}` : p);

  function report(): HostInstallReport {
    const release = readTrimmed(path.join(programDir, '.hestia-release'));
    const command = deps.env.HESTIA_COMMAND_NAME || 'hestia';
    const service = deps.env.HESTIA_SERVICE_NAME || (command === 'hestia-dev' ? 'hestia-dev-api' : 'hestia-api');
    const nodeBin = deps.env.HESTIA_NODE_BIN || null;
    const tmuxDir = deps.env.HESTIA_TMUX_DIR || null;
    const isRelease = release !== null && isReleaseTag(release);
    return {
      v: 1,
      version: deps.version,
      release: isRelease ? release : null,
      programDir: short(programDir),
      dataDir: short(deps.stateDir),
      service,
      command: short(path.join(deps.home, '.local', 'bin', command)),
      ownNode: nodeBin ? short(nodeBin) : null,
      ownTmux: tmuxDir ? short(path.join(tmuxDir, 'tmux')) : null,
      removable: isRelease && existsSync(deps.installScript),
      upgradable: isRelease,
    };
  }

  // The upgrade's files: what it started from and when, the installer it
  // runs, its exit code once it ends (written by the detached shell).
  const upgradeDir = path.join(deps.stateDir, 'host-upgrade');
  const upgradeLog = path.join(deps.stateDir, 'host-upgrade.log');
  const startedFile = path.join(upgradeDir, 'started.json');
  const exitFile = path.join(upgradeDir, 'exit');
  // The release public key the first install saved beside the program
  // (install.sh's SAVED_PUBLIC_KEY, HESTIA_HOME/release-public.pem).
  const savedKey = path.join(path.dirname(programDir), 'release-public.pem');

  function upgradeStatus(): HostUpgradeStatus {
    let started: { from: string; startedAt: number } | null = null;
    try {
      started = JSON.parse(readFileSync(startedFile, 'utf8')) as { from: string; startedAt: number };
    } catch {
      return { v: 1, state: 'idle', from: null, startedAt: null, exitCode: null, lastLine: null };
    }
    const exitText = readTrimmed(exitFile);
    const exitCode = exitText !== null && /^\d+$/.test(exitText) ? Number(exitText) : null;
    const lastLine = lastLineOf(upgradeLog);
    const base = { v: 1 as const, from: started.from, startedAt: started.startedAt, exitCode, lastLine };
    if (exitText !== null) return { ...base, state: exitCode === 0 ? 'done' : 'failed' };
    return { ...base, state: deps.now() - started.startedAt > UPGRADE_LIMIT_MS ? 'failed' : 'running' };
  }

  async function upgrade(atLeast: string): Promise<HostUpgradeAnswer | null> {
    const current = report();
    if (!current.release) return null;
    // Only ever up: an app that isn't newer than this host changes nothing.
    const order = compareReleaseVersions(current.release, atLeast);
    if (order === null || order >= 0) return { started: false, reason: 'current' };
    if (upgradeStatus().state === 'running') return { started: false, reason: 'running' };
    if (!existsSync(savedKey)) return { started: false, reason: 'no_key' };
    const base = (deps.env.HESTIA_UPGRADE_BASE || RELEASE_DOWNLOAD_BASE).replace(/\/+$/, '');
    let files: Buffer[];
    try {
      files = await Promise.all(['install.sh', 'SHA256SUMS', 'SHA256SUMS.sig'].map((name) => deps.download(`${base}/${name}`)));
    } catch {
      return { started: false, reason: 'download' };
    }
    const [installer, sums, signature] = files as [Buffer, Buffer, Buffer];
    let signed = false;
    try {
      signed = verify('sha256', sums, readFileSync(savedKey, 'utf8'), signature);
    } catch {
      signed = false;
    }
    if (!signed) return { started: false, reason: 'signature' };
    const lines = sums.toString('utf8').split('\n').map((line) => line.trim().split(/\s+/).map((part) => part.replace(/^\*/, '')));
    const want = lines.find(([, name]) => name === 'install.sh')?.[0];
    if (!want || createHash('sha256').update(installer).digest('hex') !== want) return { started: false, reason: 'checksum' };
    // The signed SHA256SUMS names its release (its bundle, hestia-<tag>.tar.gz):
    // an older release's signed files served again (a replay) can't take
    // this host back, or run an older installer, because it isn't newer.
    const signedReleases = lines.flatMap(([, name]) => /^hestia-(v.+)\.tar\.gz$/.exec(name ?? '')?.[1] ?? []).filter(isReleaseTag);
    if (signedReleases.length !== 1) return { started: false, reason: 'checksum' };
    if (compareReleaseVersions(signedReleases[0]!, current.release) !== 1) return { started: false, reason: 'current' };

    mkdirSync(upgradeDir, { recursive: true, mode: 0o700 });
    rmSync(exitFile, { force: true });
    const script = path.join(upgradeDir, 'install.sh');
    writeFileSync(script, installer, { mode: 0o600 });
    writeFileSync(startedFile, JSON.stringify({ from: current.release, startedAt: deps.now() }), { mode: 0o600 });
    writeFileSync(upgradeLog, '', { mode: 0o600 });
    // No HESTIA_VERSION: the installer takes its channel's latest and keeps
    // what is here when that is older (install.sh, "不降版"). It installs
    // where this one is (HESTIA_HOME), asks nothing (no terminal).
    const env: NodeJS.ProcessEnv = { ...deps.env, HESTIA_HOME: path.dirname(programDir) };
    delete env.HESTIA_VERSION;
    deps.start('sh', ['-c', 'sh "$1" </dev/null; echo $? >"$2"', 'hestia-upgrade', script, exitFile], upgradeLog, env);
    return { started: true, from: current.release };
  }

  return {
    report,
    uninstall() {
      if (!report().removable) return null;
      const log = path.join(deps.stateDir, 'host-uninstall.log');
      deps.start('bash', [deps.installScript, '--uninstall', '--yes'], log, deps.env);
      return { started: true, log: short(log) };
    },
    upgrade,
    upgradeStatus,
  };
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

/** A log's last line with text, its colours taken out; reads only its end. */
function lastLineOf(file: string): string | null {
  try {
    const size = statSync(file).size;
    const fd = openSync(file, 'r');
    try {
      const length = Math.min(size, 8192);
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').replace(ANSI, '').split('\n').map((line) => line.trim()).filter(Boolean);
      return lines.at(-1) ?? null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * The removal, in a session of its own (detached): the service's stop
 * ends only its main process (KillMode=process on Linux, a process group
 * of its own for launchd), so the script outlives the backend it stops.
 */
export function startDetached(command: string, args: string[], log: string, env: NodeJS.ProcessEnv): void {
  const fd = openSync(log, 'a', 0o600);
  try {
    const child = spawn(command, args, { detached: true, stdio: ['ignore', fd, fd], env: { ...env, HOME: os.homedir() } });
    child.unref();
  } finally {
    closeSync(fd);
  }
}
