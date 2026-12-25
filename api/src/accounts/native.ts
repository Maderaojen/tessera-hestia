import { getRuntimeDriverForProvider, productProviders } from '../runtimes/index.js';
import { accountIdFor, NATIVE_ACCOUNT_NAME, NATIVE_SOURCE } from './ids.js';
import type { AccountCommand, AccountSource, SourceAccount } from './types.js';

// Each provider CLI's own default account, where that provider's original
// runtime keeps its data (its nativeLocations). Always the first source.

export function nativeAccountList(): SourceAccount[] {
  return productProviders().map((provider) => {
    const runtime = getRuntimeDriverForProvider(provider);
    const { home, conversationRoot } = runtime.nativeLocations();
    return {
      id: accountIdFor(NATIVE_SOURCE, provider, NATIVE_ACCOUNT_NAME), source: NATIVE_SOURCE, provider, name: NATIVE_ACCOUNT_NAME,
      home, conversationRoot, runtimeId: runtime.runtimeId, launchable: true, launchProfileId: `native:${runtime.nativeProfile.configKey}`,
      executable: runtime.nativeProfile.defaultExecutable, command: runtime.nativeProfile.defaultExecutable,
    };
  });
}

/** The bare CLI, with what makes it use this home (Codex: CODEX_HOME) and nothing inherited that would point it elsewhere. */
export function nativeAccountCommand(provider: string): AccountCommand | null {
  const known = productProviders().find((candidate) => candidate === provider);
  if (!known) return null;
  const runtime = getRuntimeDriverForProvider(known);
  const { home } = runtime.nativeLocations();
  return {
    argv: [runtime.nativeProfile.defaultExecutable],
    env: { ...runtime.nativeLaunchEnv?.({ home }) },
    unsetEnv: [...(runtime.accountStatus?.nativeUnsetEnv ?? [])],
  };
}

export const nativeSource: AccountSource = {
  id: NATIVE_SOURCE,
  list: async () => ({ accounts: nativeAccountList(), available: true, problem: null }),
  command: async ({ provider }) => nativeAccountCommand(provider),
};
