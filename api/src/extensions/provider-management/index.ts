import { PROVIDER_MANAGEMENT_CAPABILITY, PROVIDER_MANAGEMENT_MODULE_ID, type ProviderProfile } from '../../contract/providers.js';
import type { HestiaModule, ModuleHost, SourceAccount } from '../../module-host/types.js';
import { createDeviceLogins } from './device-login.js';
import { createProviderRouter } from './router.js';
import { createProviderService } from './service.js';

// Account management as a built-in module (ADR 0044, ADR 0070) with its
// routes under /api/providers and its own capability. It reads and adds
// accounts only through the core's account sources, on the module host's
// ports; taking it out (this folder and its line in main.ts) leaves the
// accounts as they are.

/** How the account is logged in again from the app, if it can be. */
function loginKind(host: ModuleHost, provider: string): ProviderProfile['login'] {
  return host.runtimes.codeLogin(provider) ? 'code' : provider === 'codex' ? 'device' : null;
}

function profileOf(host: ModuleHost, account: SourceAccount): ProviderProfile {
  return {
    id: account.id, accountId: account.id,
    launchProfileId: account.launchProfileId ?? (host.runtimes.accountHome(account.provider) ? host.accounts.launchProfileId(account.source, account.provider, account.name) : null),
    provider: account.provider, name: account.name, label: account.label ?? account.name, source: account.source, command: account.command ?? '',
    installed: account.installed ?? true, ready: account.ready ?? account.launchable, commandReady: account.commandReady ?? true, login: loginKind(host, account.provider),
  };
}

async function nativeProfileList(host: ModuleHost): Promise<ProviderProfile[]> {
  return Promise.all(host.accounts.native().map(async (entry): Promise<ProviderProfile> => {
    const installed = await host.programs.onPath(entry.executable);
    return {
      id: entry.launchProfileId, accountId: entry.accountId, launchProfileId: entry.launchProfileId,
      provider: entry.provider, name: entry.name, label: entry.label, source: 'native',
      command: entry.defaultCommand,
      installed, ready: true, commandReady: installed, login: loginKind(host, entry.provider),
    };
  }));
}

export function createProviderManagementModule(host: ModuleHost): HestiaModule {
  const refresh = (accountId?: string) => { void host.accounts.refreshAfterLogin(accountId).catch(() => undefined); };
  // A device login that succeeded: that account first (account-status's `checking`).
  const logins = createDeviceLogins((accountId) => refresh(accountId));
  process.once('exit', () => logins.cancelAll());
  const service = createProviderService({
    native: () => nativeProfileList(host),
    accounts: (force = false) => host.accounts.list(force),
    manageable: () => host.accounts.manageable(),
    profileOf: (account) => profileOf(host, account),
    providers: host.runtimes.accountHomeProviders(),
    changed: async () => { await host.accounts.list(true); refresh(); },
    sourceErrorOf: host.accounts.sourceErrorOf,
  });
  const router = createProviderRouter({ requireLogin: host.auth.requireLogin, service, logins, accounts: () => host.accounts.logins(), http: host.http });
  return { id: PROVIDER_MANAGEMENT_MODULE_ID, capabilities: [PROVIDER_MANAGEMENT_CAPABILITY], routes: [{ path: '/providers', router }] };
}
