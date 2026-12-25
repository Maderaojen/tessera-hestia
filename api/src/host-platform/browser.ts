// Opening a page in this machine's browser (`hestia web`):
// the one place that knows each system's command. macOS has `open`; Linux
// `xdg-open`; WSL (which reports linux, host-platform/index.ts) opens the
// Windows browser — `wslview` (wslu) when it is there, else `explorer.exe`,
// which hands a URL to the default browser. WSL 2 forwards 127.0.0.1 to
// Windows by default, so the same address works there.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { childEnv } from '../programs/child-env.js';

export type BrowserCommand = { file: string; args: string[] };

/** Whether this Linux is WSL: its kernel says Microsoft, or WSL set its variables. */
export function isWsl(env: NodeJS.ProcessEnv = process.env, kernel: () => string = () => readFileSync('/proc/sys/kernel/osrelease', 'utf8')): boolean {
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return true;
  try {
    return /microsoft/i.test(kernel());
  } catch {
    return false;
  }
}

/** The commands to try, in order, to open `url`; none where there is no browser to open. */
export function browserCommands(url: string, platform: NodeJS.Platform, wsl: boolean): BrowserCommand[] {
  if (platform === 'darwin') return [{ file: 'open', args: [url] }];
  if (platform === 'linux' && wsl) return [{ file: 'wslview', args: [url] }, { file: 'explorer.exe', args: [url] }];
  if (platform === 'linux') return [{ file: 'xdg-open', args: [url] }];
  return [];
}

/** Starts `command` detached; whether it could be started (false: not installed). */
export type Launcher = (command: BrowserCommand) => Promise<boolean>;

export const launchDetached: Launcher = (command) => new Promise((resolve) => {
  const child = spawn(command.file, command.args, { detached: true, stdio: 'ignore', env: childEnv() });
  child.once('error', () => resolve(false));
  child.once('spawn', () => {
    child.unref();
    resolve(true);
  });
});

/** Opens `url` with the first command that starts; false when none did. */
export async function openInBrowser(url: string, deps: { platform?: NodeJS.Platform; wsl?: boolean; launch?: Launcher } = {}): Promise<boolean> {
  const platform = deps.platform ?? process.platform;
  const wsl = deps.wsl ?? (platform === 'linux' && isWsl());
  const launch = deps.launch ?? launchDetached;
  for (const command of browserCommands(url, platform, wsl)) {
    if (await launch(command)) return true;
  }
  return false;
}
