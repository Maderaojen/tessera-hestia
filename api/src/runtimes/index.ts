import type { Provider } from '../records/types.js';
import { agyRuntime } from './agy.js';
import { claudeCodeRuntime } from './claude-code.js';
import { codexCliRuntime } from './codex-cli.js';
import type { RuntimeDriver, RuntimeId } from './types.js';

// The one list of runtimes. Its order is the order the launch catalog and
// account listing present them in.
const RUNTIMES: Record<RuntimeId, RuntimeDriver | undefined> = {
  'claude-code': claudeCodeRuntime,
  'codex-cli': codexCliRuntime,
  agy: agyRuntime,
  'legacy-unknown': undefined,
};

export function getRuntimeDriver(runtimeId: RuntimeId): RuntimeDriver | undefined {
  return RUNTIMES[runtimeId];
}

/** The runtime that runs a provider's own default account: its first one. */
export function getRuntimeDriverForProvider(provider: Provider): RuntimeDriver {
  return runtimeDrivers().find((driver) => driver.provider === provider)!;
}

/** Every runtime this build can drive, in presentation order. */
export function runtimeDrivers(): RuntimeDriver[] {
  return Object.values(RUNTIMES).filter((driver): driver is RuntimeDriver => driver !== undefined);
}

/** The product providers those runtimes belong to, each once, in order. */
export function productProviders(): Provider[] {
  return [...new Set(runtimeDrivers().map((driver) => driver.provider))];
}

export { isRuntimeId } from '../contract/runtimes.js';

/**
 * The runtime an account source's account of this provider runs. A source
 * names only the product provider, so this is the one runtime of that
 * provider that runs in an account's own home; none means such accounts
 * of it aren't launchable here.
 */
export function accountHomeRuntimeFor(provider: string): RuntimeDriver | undefined {
  return runtimeDrivers().find((driver) => driver.provider === provider && driver.accountHome);
}

/**
 * The runtime whose CLI reports an account's usage. Accounts belong to a
 * product provider (account sources and the native homes are per provider), so this is
 * the one runtime of that provider with a usage source, if any.
 */
export function accountRuntimeFor(provider: string): RuntimeDriver | undefined {
  return runtimeDrivers().find((driver) => driver.provider === provider && driver.accountStatus);
}

export { nativeLaunchArgs, runtimeForProvider } from './types.js';
export type { RuntimeDriver, RuntimeExitPlan, RuntimeId } from './types.js';
