// `hestia web`: opens this host's Hestia in this machine's browser, signed
// in (本機模式). The backend serves the web
// itself at http://127.0.0.1:<port>/ (local-web/); being able to read the
// local tool token is the proof that this is the machine's own user, so
// the command gets a one-use pairing code with it and opens the web's
// pairing link on the same origin — the page signs in without asking
// (web features/local-web/). No password, nothing kept.
//
//   hestia web [--no-open]
//
// The link is printed too: for --no-open, a session over SSH (the browser
// here isn't the person's), or a machine with no browser to open.
import { webPairingLink, type PairingCodeResponse } from '../contract/index.js';
import { t } from '../i18n/index.js';
import { usageNamed } from './usage.js';

export const WEB_USAGE = 'usage: hestia web [--no-open]';

export type WebDeps = {
  /** This backend, as the browser on this machine reaches it (http://127.0.0.1:<port>). */
  origin: string;
  commandName: string;
  /** Whether the backend serves the web pages; null when it can't be reached. */
  servesPages: () => Promise<boolean | null>;
  /** A new pairing code (with the local tool token); null when the API refused or can't be reached. */
  newPairingCode: () => Promise<PairingCodeResponse | null>;
  /** Opens the page; false when no browser could be started. */
  openBrowser: (url: string) => Promise<boolean>;
  /** Over SSH: the browser on this machine isn't in front of the person. */
  remoteSession: boolean;
  print: (line: string) => void;
  error: (line: string) => void;
};

/** Runs the command; its exit code. */
export async function webCommand(args: string[], deps: WebDeps): Promise<number> {
  let open = true;
  for (const arg of args) {
    if (arg === '--no-open') open = false;
    else {
      deps.error(`unknown option ${arg}\n${usageNamed(WEB_USAGE, deps.commandName)}`);
      return 2;
    }
  }
  const pages = await deps.servesPages();
  if (pages === null) {
    deps.error(t('cli.connect.noApi'));
    return 1;
  }
  if (!pages) {
    deps.error(t('cli.web.noPages'));
    return 1;
  }
  const issued = await deps.newPairingCode();
  if (!issued) {
    deps.error(t('cli.connect.noApi'));
    return 1;
  }
  const link = webPairingLink(deps.origin, deps.origin, issued.code);
  const minutes = Math.max(1, Math.round(issued.expiresInMs / 60_000));
  const opened = open && !deps.remoteSession && await deps.openBrowser(link);
  if (opened) deps.print(t('cli.web.opened'));
  else deps.print(t(deps.remoteSession && open ? 'cli.web.remote' : 'cli.web.openThis'));
  deps.print(`  ${link}`);
  deps.print(t('cli.web.validFor', { minutes, command: deps.commandName }));
  return 0;
}
