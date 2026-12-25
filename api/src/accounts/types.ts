import type { AccountCommand, RuntimeId } from '../runtimes/types.js';

export type { AccountCommand };

// Accounts as the core knows them (ADR 0044): each provider CLI's own
// default account (native.ts), plus those an extension's source adds. The
// core reads every account through this interface and never knows which
// program keeps a source's accounts.

/** 'native' (ids.ts NATIVE_SOURCE) is the CLIs' own default accounts; any other value is an extension's opaque id. */
export type AccountSourceId = string;

/** One account a source has, as every user of accounts reads it. */
export type SourceAccount = {
  id: string; // ids.ts accountIdFor
  source: AccountSourceId;
  provider: string;
  name: string;
  // The source's own name for it, if it keeps one.
  label?: string;
  home: string;
  // Where its CLI keeps conversations; null when the runtime doesn't say.
  conversationRoot: string | null;
  // The runtime a launch of it runs; null: no runtime here can launch it.
  runtimeId: RuntimeId | null;
  // Whether it can be offered as a launch option now (its runtime is
  // there, its folders exist and are the ones the runtime expects).
  launchable: boolean;
  // Its launch option's id (ids.ts launchProfileIdFor; native: native:<configKey>).
  launchProfileId: string | null;
  // The program a launch snapshot records for it. A launch asks the
  // source again (AccountSource.command); this is only the fallback.
  executable?: string;
  // The terminal command the source set up for it, and whether it is there.
  command?: string;
  commandReady?: boolean;
  // Whether the source has it set up (its home is there), and whether its
  // provider's CLI is installed; absent: the source doesn't say.
  ready?: boolean;
  installed?: boolean;
};

/** A source's answer: its accounts, and why the list may be incomplete. */
export type SourceListing = {
  accounts: SourceAccount[];
  // Whether the source works on this host (e.g. its program is installed).
  available: boolean;
  // Set when the source should have answered and couldn't; a source that
  // simply isn't set up here is not a problem.
  problem: null | { code: string };
};

/** What creating an account asks for. */
export type CreateAccountInput = { provider: string; name: string; label: string; command: string };

/**
 * Whether a source can add accounts now. `missing`: its program isn't
 * installed (`canEnable`: it can install it); `needs_update`: too old.
 */
export type ManageStatus = {
  state: 'missing' | 'ready' | 'needs_update' | 'unavailable';
  version: string | null;
  canEnable: boolean;
  // The providers it can add accounts of, when it says.
  providers?: string[];
};

/** A refusal a source reports with a fixed code (never its program's own output). */
export class AccountSourceError extends Error {
  constructor(readonly code: string, readonly kind: 'invalid' | 'conflict' | 'unavailable' | 'failed' = 'invalid') { super(code); }
}

export type AccountSource = {
  id: AccountSourceId;
  list(): Promise<SourceListing>;
  /**
   * How to run the provider's CLI as this account: interactive launch,
   * usage probe, login, one of its subcommands. `snapshot` is what a
   * recorded launch kept (possibly an older format); null: not runnable.
   */
  command(ref: { provider: string; name: string; snapshot?: { executable?: string } }): Promise<AccountCommand | null>;
  /** Present on a source that can add accounts (the account management extension uses it). */
  manage?: {
    status(): Promise<ManageStatus>;
    create(input: CreateAccountInput): Promise<SourceAccount>;
    enable?(): Promise<void>;
  };
};
