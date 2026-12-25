import type { AssistRefusal, AssistResult } from '../../assist/choice.js';
import type { CliProcessorChoice, CliProcessorOptions } from '../../assist/processor.js';
import type { AssistModelCatalog, AssistSettings } from '../../contract/assist.js';
import type { LaunchOption } from '../../contract/meta.js';
import type { Processor } from '../../contract/processor.js';
import type { RuntimeId } from './accounts.js';

// Running an LLM for Hestia itself: the CLI processors and the AI-assist
// account they run on.
// Part of the module host's types: modules reach it through ../types.ts.

// How a module runs a CLI processor on the AI-assist account (assist/processor.ts).
export type { CliProcessorChoice, CliProcessorOptions } from '../../assist/processor.js';

/** A CLI processor run on a given account (ModuleHost.processors.cliOn): its own runner folder, timeout and log prefix. */
export type ModuleCliRun = { profileId: string; model: string; effort: string | null; runnerDir: string; timeoutMs: number; logTag: string; tmpPrefix: string };

/** An account as the CLI processor sees it (ModuleHost.processors.cliAccount). */
export type ModuleCliAccount =
  | { available: false }
  | { available: true; label: string; runtimeId: RuntimeId; limited: null | { until: string | null } };

/** The AI-assist choice before and after a change (ModuleHost.assist.onChanged). */
export type ModuleAssistChange = { before: AssistSettings; after: AssistSettings };

/** Why an AI-assist choice can't be used, as an error to send (ModuleHost.assist). */
export type ModuleAssistRefusal = AssistRefusal;

export type ModuleAssistResult<T> = AssistResult<T>;

export type ModuleProcessorsPort = {
  cli(options: CliProcessorOptions): Promise<CliProcessorChoice>;
  /**
   * The CLI processor on a given account, model and effort (not the
   * AI-assist choice), for a caller that keeps its own choice and pauses
   * itself (the recaps). The account is looked up on every run: gone,
   * the run fails `profile_unavailable`. Optional, added 2026-12-17.
   */
  cliOn?(options: ModuleCliRun): Processor;
  /** Whether an account can run the CLI processor now, and over its usage limit. Optional, added 2026-12-17. */
  cliAccount?(profileId: string): Promise<ModuleCliAccount>;
};

/**
 * Hestia's one AI-assist account, model and effort (ADR 0066 §1), the
 * accounts it can be and their models, and whether a choice can be used.
 * Optional, added 2026-12-17.
 */
export type ModuleAssistPort = {
  load(): Promise<AssistSettings>;
  /** Writes the choice; listeners hear of it when it differs. */
  save(choice: AssistSettings): Promise<void>;
  onChanged(listener: (change: ModuleAssistChange) => void): () => void;
  /** The accounts AI assist can run on (Codex and Claude Code). */
  profiles(): Promise<LaunchOption[]>;
  /** An account's models, or why they can't be listed. */
  models(profileId: string, refresh: boolean): Promise<ModuleAssistResult<AssistModelCatalog>>;
  /** null when the choice can be used (all three null is "none picked"), else why not. */
  check(choice: AssistSettings): Promise<ModuleAssistRefusal | null>;
};
