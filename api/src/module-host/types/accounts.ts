import type { AccountSource, SourceAccount } from '../../accounts/types.js';
import type { RuntimeId } from '../../runtimes/types.js';

// The accounts the CLIs run as, and the CLIs.
// Part of the module host's types: modules reach it through ../types.ts.

// The core's account-source interface (accounts/types.ts, ADR 0044): what a
// module adds accounts through, and how it reads them. Version 4.
export type { AccountSource, CreateAccountInput, ManageStatus, SourceAccount, SourceListing } from '../../accounts/types.js';

export type { RuntimeId } from '../../runtimes/types.js';

/** A refusal an account source reports, with a fixed code (never its program's own output). Version 4. */
export type ModuleAccountSourceErrorKind = 'invalid' | 'conflict' | 'unavailable' | 'failed';

/** A CLI's own default account here, as the launch options name it. Version 4. */
export type ModuleNativeAccount = {
  accountId: string;
  launchProfileId: string;
  provider: string;
  name: string;
  label: string;
  /** The program its launches run (the host's setting), and the CLI's usual one. */
  executable: string;
  defaultCommand: string;
};

/** An account a login can be run for: how to run its CLI and the environment for a login. Version 4. */
export type ModuleLoginAccount = { id: string; provider: string; launch: readonly string[]; env: NodeJS.ProcessEnv };

/** A launch profile, with the account whose quota it uses (null: none known). */
export type ModuleLaunchProfile = { id: string; label: string; accountId: string | null };

/** The accounts the CLIs run as (ADR 0044): the native ones and every source's. Version 4. */
export type ModuleAccountsPort = {
  /** The id an account is known by (`<source>:<provider>:<name>`); opaque to the app. */
  accountId(source: string, provider: string, name: string): string;
  /** A non-native account's launch option id. */
  launchProfileId(source: string, provider: string, name: string): string;
  /** The CLIs' own default accounts, one per runtime. */
  native(): ModuleNativeAccount[];
  /** Every source's accounts, read once and kept a while; `refresh` reads them again. */
  list(refresh?: boolean): Promise<{ accounts: SourceAccount[]; problems: { source: string; code: string }[] }>;
  /** The sources that can add accounts. */
  manageable(): AccountSource[];
  /** The error a source's `manage` throws for a refusal, which the account management answers with. */
  sourceError(code: string, kind?: ModuleAccountSourceErrorKind): Error;
  /** That refusal's code and kind, or null for any other error. */
  sourceErrorOf(error: unknown): { code: string; kind: ModuleAccountSourceErrorKind } | null;
  /** Reads the accounts' usage again after a login (that account first). */
  refreshAfterLogin(accountId?: string): Promise<void>;
  /** Every account with its usage read, as a login is run for it. */
  logins(): Promise<ModuleLoginAccount[]>;
  /** What a CLI can be started on: every launch profile, each with its account. */
  launchProfiles(): Promise<ModuleLaunchProfile[]>;
  /** What is known of the accounts' quota (account-status/): the last usage read, and the limits their CLIs were seen to hit. */
  quota: {
    /** The lower of its 5-hour and 7-day remaining percent (null inside: neither is known); null when its usage couldn't be read. */
    remaining(accountId: string): Promise<{ remainingPercent: number | null } | null>;
    /** Asks for a newer reading; account-status limits how often one is made. */
    refresh(): Promise<void>;
    /** Writes down that it is over its limit until then. */
    recordLimit(accountId: string, until: string): Promise<void>;
    /** Until when it is over its limit, as written down; null when it isn't. */
    limitedUntil(accountId: string): Promise<string | null>;
  };
};

/** The AI CLIs Hestia runs. Version 4. */
export type ModuleRuntimesPort = {
  /** The program names their processes go by (the host's process list). */
  processNames(): string[];
  /** The runtime that runs this provider's CLI in an account's own home (its conversations in `conversationSubdir`), if any. */
  accountHome(provider: string): { runtimeId: RuntimeId; conversationSubdir: string } | null;
  /** The providers a runtime here runs in an account home, by name. */
  accountHomeProviders(): { id: string; label: string }[];
  /** Whether this provider's account logs in again from the app with a code (else, for Codex, a device login). */
  codeLogin(provider: string): boolean;
};
