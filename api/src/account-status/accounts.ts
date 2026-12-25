import { NATIVE_SOURCE } from '../accounts/ids.js';
import { nativeAccountCommand, nativeAccountList } from '../accounts/native.js';
import { accountSource, listSourceAccounts } from '../accounts/registry.js';
import type { AccountCommand, SourceAccount } from '../accounts/types.js';
import { findProgram } from '../programs/command-path.js';
import { probePath } from '../programs/probe-path.js';
import { accountRuntimeFor } from '../runtimes/index.js';
import type { AccountRef } from '../account-readers/types.js';

// Every account on this host, as the account sources (accounts/) list
// them: each provider CLI's own default account, plus those an extension
// adds. Each is probed by running the CLI the way its source runs it.

export { probePath };

// A probe starts the CLI too: its own update check stays off (ADR 0030).
function updateCheckOffEnv(provider: string): Record<string, string> {
  return { ...accountRuntimeFor(provider)?.updateCheckOff?.env };
}

/** An account and the command its source runs it with, as a probe or login starts it. */
export function accountRefOf(account: SourceAccount, command: AccountCommand): AccountRef {
  return {
    id: account.id, provider: account.provider, name: account.name, ...(account.label ? { label: account.label } : {}), source: account.source, home: account.home,
    launch: [...command.argv], env: { PATH: probePath(), ...updateCheckOffEnv(account.provider), ...command.env }, unsetEnv: [...command.unsetEnv],
  };
}

// Each provider CLI's own default account, located where that provider's
// original runtime keeps its native data.
export function nativeAccounts(): AccountRef[] {
  return nativeAccountList().map((account) => accountRefOf(account, nativeAccountCommand(account.provider)!));
}

/**
 * Every source's accounts that can be run now. `sourcesComplete`: every
 * source answered; `janusAvailable` (contract v1's name, until v2): another
 * source than the native one works here and every source answered.
 */
export async function listAccounts(): Promise<{ accounts: AccountRef[]; janusAvailable: boolean; sourcesComplete: boolean }> {
  const found = await listSourceAccounts();
  const refs = await Promise.all(found.accounts.map(async (account) => {
    const command = await accountSource(account.source)?.command({ provider: account.provider, name: account.name, ...(account.executable ? { snapshot: { executable: account.executable } } : {}) }).catch(() => null);
    return command ? accountRefOf(account, command) : null;
  }));
  return {
    accounts: refs.filter((ref): ref is AccountRef => ref !== null),
    janusAvailable: found.sources.some((source) => source.id !== NATIVE_SOURCE && source.available) && found.problems.length === 0,
    sourcesComplete: found.problems.length === 0,
  };
}

/** Whether a command is a program on `searchPath` (or, absolute, a program). */
export async function commandOnPath(command: string, searchPath = probePath()): Promise<boolean> {
  return findProgram(command, searchPath) !== null;
}
