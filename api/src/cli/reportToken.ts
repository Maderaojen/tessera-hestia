// `hestia report-token`: the tokens another host's scripts send their
// reports to this host's tickets with (report-tokens/). The token goes
// into a file only this user can read, never onto the screen: a terminal's
// history and an agent's transcript keep what is printed.
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { REPORT_TOKEN_DAYS_DEFAULT, type ReportTokenCreated, type ReportTokenList, type ReportTokenRequest } from '../contract/reportTokens.js';
import { t } from '../i18n/index.js';
import { usageNamed } from './usage.js';

export const REPORT_TOKEN_USAGE = `usage: hestia report-token create --name NAME --host HOST --out FILE [--folder DIR] [--days N]
       hestia report-token list
       hestia report-token revoke ID`;

export type ReportTokenDeps = {
  api: <T>(route: string, init?: { method?: string; body?: unknown }) => Promise<T>;
  fail: (message: string) => never;
  log: (line: string) => void;
  cwd: string;
  commandName: string;
};

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** `--name value` pairs, each once and known; null when they aren't. */
function optionsOf(args: string[]): Record<string, string> | null {
  const read: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const option = args[index]!;
    const value = args[index + 1];
    if (!value || !['--name', '--host', '--out', '--folder', '--days'].includes(option) || read[option] !== undefined) return null;
    read[option] = value;
  }
  return read;
}

async function create(args: string[], deps: ReportTokenDeps): Promise<void> {
  const options = optionsOf(args);
  const { '--name': name, '--host': host, '--out': out, '--folder': folder = '.', '--days': days = String(REPORT_TOKEN_DAYS_DEFAULT) } = options ?? {};
  if (!name || !host || !out || !/^\d{1,3}$/.test(days)) return deps.fail(usageNamed(REPORT_TOKEN_USAGE, deps.commandName));
  const file = path.resolve(deps.cwd, out);
  if (await access(file).then(() => true, () => false)) return deps.fail(t('cli.reportToken.exists', { file }));
  const body: ReportTokenRequest = { name, host, folder: path.resolve(deps.cwd, folder), days: Number(days) };
  const { reportToken, token } = await deps.api<ReportTokenCreated>('/report-tokens', { method: 'POST', body });
  try {
    await writeFile(file, `${token}\n`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    await deps.api(`/report-tokens/${reportToken.id}`, { method: 'DELETE' });
    return deps.fail(t('cli.reportToken.unwritten', { file, reason: (error as NodeJS.ErrnoException).code ?? 'error' }));
  }
  deps.log(t('cli.reportToken.created', { name, id: reportToken.id, expires: day(reportToken.expiresAt), file, host }));
}

export async function reportTokenCommand(args: string[], deps: ReportTokenDeps): Promise<void> {
  const [what, ...rest] = args;
  if (what === 'create') return create(rest, deps);
  if (what === 'list' && !rest.length) {
    const { reportTokens } = await deps.api<ReportTokenList>('/report-tokens');
    if (!reportTokens.length) return deps.log(t('cli.reportToken.none'));
    for (const { id, name, host, folder, expiresAt } of reportTokens) {
      const until = expiresAt <= Date.now() ? t('cli.reportToken.expired') : t('cli.reportToken.until', { expires: day(expiresAt) });
      deps.log(`${id}  ${name}  ${host}  ${folder}  ${until}`);
    }
    return;
  }
  if (what === 'revoke' && rest.length === 1) {
    await deps.api(`/report-tokens/${encodeURIComponent(rest[0]!)}`, { method: 'DELETE' });
    return deps.log(t('cli.reportToken.revoked', { id: rest[0]! }));
  }
  return deps.fail(usageNamed(REPORT_TOKEN_USAGE, deps.commandName));
}
