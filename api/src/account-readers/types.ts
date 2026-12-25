// Per-account usage/limit status for every LLM provider account on this host.
// Each provider has its own "most official available" source (see
// docs/reference/account-status.md): Codex → the CLI's own app-server JSON-RPC,
// Claude and Agy → the CLI's own `/usage`, in print mode. Nothing here calls undocumented
// HTTP endpoints or reads OAuth tokens; the one field read from Claude's
// credentials file is when its login expires (login-expiry.ts, ADR 0028).

/** 'native', or the id of the account source (accounts/) the account came from. */
export type AccountSource = string;

// Moved to accounts/ids.ts (ADR 0044); re-exported until its users move.
export { accountIdFor, NATIVE_ACCOUNT_NAME } from '../accounts/ids.js';

// One launchable account: how to start the provider's own CLI as that account.
export type AccountRef = {
  id: string;
  provider: string;
  name: string;
  label?: string;
  source: AccountSource;
  home: string;
  // argv prefix that launches the provider CLI as this account; provider
  // specific arguments are appended by the probe.
  launch: string[];
  env: Record<string, string>;
  // Variables that must NOT leak in from our own environment (e.g. a parent
  // CLAUDE_CONFIG_DIR would silently point a native probe at another account).
  unsetEnv: string[];
};

// The wire shapes are the contract's (contract/accountStatus.ts).
export type { AccountState, AccountStatus, Credits, LoginExpiry, LoginExpiryState, UsageWindow } from '../contract/accountStatus.js';
import type { AccountStatus, UsageWindow } from '../contract/accountStatus.js';

export function usageWindow(
  id: string, label: string, usedPercent: number, windowMinutes: number | null,
  resetsAt: string | null, resetsText: string | null = null,
): UsageWindow {
  const used = Math.min(100, Math.max(0, usedPercent));
  return { id, label, usedPercent: used, remainingPercent: 100 - used, windowMinutes, resetsAt, resetsText };
}

export function baseStatus(account: AccountRef, now: Date = new Date()): AccountStatus {
  return {
    id: account.id, provider: account.provider, name: account.name, ...(account.label ? { label: account.label } : {}), source: account.source,
    state: 'error', method: null, identity: { email: null, plan: null },
    windows: [], credits: null, error: null, problem: null, fetchedAt: now.toISOString(), login: null,
    lastSuccessAt: null, stale: false,
  };
}

/**
 * How a provider CLI logs an account in again with the code pasted back
 * (account-status/login.ts runs it; claude-login.ts is Claude's). Every
 * reading is of the CLI's own output, which is never kept or logged.
 */
export type AccountLoginProtocol = {
  // Arguments after the account's launch prefix.
  loginArgs(email: string | null): string[];
  statusArgs: string[];
  // The sign-in URL, once the CLI is waiting for the code; null until then.
  readPrompt(stdout: string): { url: string } | null;
  // Whether a pasted code has the shape the CLI accepts at all.
  codeLooksValid(code: string): boolean;
  // What the CLI said about the submitted code, from its output since then.
  readOutcome(stdout: string, stderr: string): 'succeeded' | 'invalid_code' | 'failed' | null;
  // The signed-in email from the status command's output.
  readEmail(stdout: string): string | null;
};
