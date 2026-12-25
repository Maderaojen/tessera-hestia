import type { ConversationRecapEvent, RecapErrorCode } from '../../contract/recap.js';
import type { ModuleCliAccount, ModuleHost } from '../../module-host/types.js';
import type { RecapOutput } from './schema.js';
import type { RecapStore } from './store.js';

// Everything recap/ reads from or does to the rest of the app: the host's
// own ports as they are (module-host/types.ts), its recap files, one CLI
// run, the clock and its events. The real ones are put together in
// wiring.ts; tests pass their own.

export type RecapRunRequest = { profileId: string; model: string; effort: string | null; prompt: string };

export type RecapRunResult =
  | { ok: true; output: RecapOutput }
  // `until`: for account_limited, when the limit resets, if the CLI said.
  | { ok: false; code: RecapErrorCode; until?: string | null; params?: Record<string, string> };

export type RecapPorts = {
  // The sessions' conversations (ModuleHost.conversations).
  conversations: Pick<NonNullable<ModuleHost['conversations']>, 'list' | 'ofSession' | 'get'>;
  // The accounts a recap can run on, their models, and whether a choice can be used (ModuleHost.assist).
  assist: Pick<NonNullable<ModuleHost['assist']>, 'profiles' | 'models' | 'check'>;
  // Whether the account is still a launch option, and over its limit (ModuleHost.processors.cliAccount).
  cliAccount(profileId: string): Promise<ModuleCliAccount>;
  // The recap files (store.ts).
  store: Pick<RecapStore, 'read' | 'update' | 'applyBatch' | 'setItemStatus'>;
  // One CLI run on the account (runner.ts).
  runBatch(request: RecapRunRequest): Promise<RecapRunResult>;

  now(): Date;
  publish(event: ConversationRecapEvent): void;
};
