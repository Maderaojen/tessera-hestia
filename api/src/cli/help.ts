// What `hestia --help` lists: the commands a person is taught. `pair` and
// `ssh-authorize` still run (the installer prints its QR code with
// `pair --no-wait`; older notes and habits), but `connect` does what they
// did (connect.ts), so the help leaves them out
// (docs/reference/terminology.md: only `hestia connect` is taught).
// `delegate`, `session` and `conversation` too run as before, but are
// `hestia agent`'s now (agent-commands/help.ts): listed once, as old names, until
// they go (docs/internal/watch-list.md W22).
import { CONNECT_USAGE } from './connect.js';
import { AGENT_USAGE, agentOldNames } from '../agent-commands/help.js';
import { FOLDER_ACCESS_USAGE } from './folderAccess.js';
import { REPORT_TOKEN_USAGE } from './reportToken.js';
import { WEB_USAGE } from './web.js';
import { combinedUsage } from './usage.js';
import { t } from '../i18n/index.js';

export const OPEN_USAGE = 'usage: hestia open [dir] [--claude|--codex|--agy] [--project NAME] [--no-attach]';
/** `pair`'s own, shown only when its options are wrong. */
export const PAIR_USAGE = 'usage: hestia pair [--url BACKEND_URL] [--link web|app|both] [--no-wait] [--json]';

/** The whole command's help, under the name this install's command goes by; the old names last, in the terminal's language. */
export function hestiaUsage(commandName: string): string {
  const usage = combinedUsage([OPEN_USAGE, CONNECT_USAGE, WEB_USAGE, AGENT_USAGE, FOLDER_ACCESS_USAGE, REPORT_TOKEN_USAGE], commandName);
  return `${usage}\n\n${t('cli.agent.help.old', { list: agentOldNames(commandName).join(t('cli.agent.help.oldSeparator')) })}`;
}
