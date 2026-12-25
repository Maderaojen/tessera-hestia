import type { AccountSource, ManageStatus } from '../../module-host/types.js';
import { fsChecks, janusAccount, type JanusHost } from './account.js';
import { findJanus } from './bin.js';
import { installerPath } from './install.js';
import { MANAGE_ERRORS, janusProvider, manageCapabilities, manageRow } from './protocol.js';
import { JanusRunError, runJanus } from './run.js';

const MANAGE_TIMEOUT_MS = 15_000;

// Adding Janus accounts (`manage capabilities`, `manage create`) and
// installing the Janus Hestia ships, for the account management extension
// through the core's AccountSource.manage. Janus locks its own registry
// across processes; nothing here is kept or logged of its output.

/** Whether Hestia may install its own Janus: it has the installer and no other janus was chosen. */
async function canInstall(): Promise<boolean> {
  return !process.env.HESTIA_JANUS_BIN && !!await installerPath();
}

async function status(host: JanusHost): Promise<ManageStatus> {
  const canEnable = await canInstall();
  const executable = await findJanus(host.programs, host.paths.userBin);
  if (!executable) return { state: 'missing', version: null, canEnable };
  try {
    const info = manageCapabilities.parse(await runJanus(host.platform.run, executable, ['manage', 'capabilities'], MANAGE_TIMEOUT_MS));
    const ready = info.capabilities.includes('create') && info.capabilities.includes('list');
    return { state: ready ? 'ready' : 'needs_update', version: info.version, canEnable };
  } catch {
    // Older than `manage`, or it answered something else.
    return { state: 'needs_update', version: null, canEnable };
  }
}

export function janusManage(host: JanusHost): NonNullable<AccountSource['manage']> {
  const refused = host.accounts.sourceError;
  return {
    status: () => status(host),
    async create(input) {
      const executable = await findJanus(host.programs, host.paths.userBin);
      if (!executable) throw refused('multi_account_unavailable', 'unavailable');
      let answer: unknown;
      try {
        answer = await runJanus(host.platform.run, executable, ['manage', 'create', '--provider', janusProvider(input.provider), '--name', input.name, '--label', input.label, '--command', input.command], MANAGE_TIMEOUT_MS);
      } catch (error) {
        // A refusal is JSON on stdout with a fixed code; anything else is a failure.
        let code: unknown;
        try { code = (JSON.parse(error instanceof JanusRunError ? error.stdout : '') as { error?: { code?: unknown } }).error?.code; } catch { /* not JSON */ }
        if (typeof code === 'string' && MANAGE_ERRORS.has(code)) throw refused(code, code.endsWith('_exists') ? 'conflict' : 'invalid');
        throw refused('source_failed', 'failed');
      }
      const row = manageRow.safeParse(answer);
      if (!row.success) throw refused('source_failed', 'failed');
      return (await janusAccount({ ...row.data, state: row.data.state ?? 'ready' }, executable, fsChecks, host)).account;
    },
    async enable() {
      const script = await installerPath();
      if (!script || process.env.HESTIA_JANUS_BIN) throw refused('install_unavailable', 'unavailable');
      try { await host.platform.run('bash', [script], { timeoutMs: 60_000 }); }
      catch { throw refused('install_failed', 'failed'); }
    },
  };
}
