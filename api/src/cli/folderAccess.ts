// `hestia folder-access`: letting this machine's Hestia read the folders the
// system guards (macOS: Full Disk Access; Settings › 資料夾權限 in the app,
// docs/reference/host-platform-caveats.md macos.tcc.prompt-blocks).
//
//   hestia folder-access [--no-wait]
//
// Only the person at the Mac can grant it, so this is for running there:
// it asks the backend to open the setting with its program picked out in
// Finder and on the clipboard (the same as the app's 在 Mac 上開啟設定),
// prints the few keys to press, and waits until the backend can read them,
// saying so. Run over ssh it still opens the setting on the Mac's screen.
import type { FolderAccess, FolderAccessShown } from '../contract/folderAccess.js';
import { t } from '../i18n/index.js';

export const FOLDER_ACCESS_USAGE = 'usage: hestia folder-access [--no-wait]';

// How often and how long it looks for the permission once the setting is open.
export const FOLDER_ACCESS_POLL_MS = 2_000;
export const FOLDER_ACCESS_WAIT_MS = 5 * 60_000;

export type FolderAccessDeps = {
  api: <T>(route: string, init?: { method?: string }) => Promise<T>;
  fail: (message: string) => never;
  log: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  // The command restarting the service, for when the permission is on but not seen yet.
  restartCommand: string | null;
};

export async function folderAccessCommand(args: string[], deps: FolderAccessDeps): Promise<void> {
  const wait = !args.includes('--no-wait');
  if (args.some((arg) => arg !== '--no-wait')) deps.fail(FOLDER_ACCESS_USAGE);

  const access = await deps.api<FolderAccess>('/folder-access');
  if (access.status === 'not_applicable') return deps.log(t('cli.folderAccess.notApplicable'));
  if (access.status === 'granted') return deps.log(t('cli.folderAccess.granted', { path: access.executable }));

  deps.log(t('cli.folderAccess.why'));
  const shown = await deps.api<FolderAccessShown>('/folder-access/show', { method: 'POST' });
  deps.log(shown.shown ? t('cli.folderAccess.opened') : t('cli.folderAccess.openYourself'));
  deps.log(`  ${access.executable}`);
  deps.log(shown.copied ? t('cli.folderAccess.stepsCopied') : t('cli.folderAccess.steps'));
  if (!wait) return;

  deps.log(t('cli.folderAccess.waiting'));
  const until = deps.now() + FOLDER_ACCESS_WAIT_MS;
  while (deps.now() < until) {
    await deps.sleep(FOLDER_ACCESS_POLL_MS);
    const next = await deps.api<FolderAccess>('/folder-access');
    if (next.status === 'granted') return deps.log(t('cli.folderAccess.granted', { path: next.executable }));
  }
  deps.log(deps.restartCommand
    ? t('cli.folderAccess.notSeenRestart', { command: deps.restartCommand })
    : t('cli.folderAccess.notSeen'));
}
