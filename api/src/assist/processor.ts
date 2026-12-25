import type { Processor } from '../contract/processor.js';
import { createCliProcessor } from '../processors/cli/processor.js';
import { assist } from './settings.js';

/** How a CLI processor runs for its caller: its own runner folder, timeout and log prefix. */
export type CliProcessorOptions = { runnerDir: string; timeoutMs: number; logTag: string; tmpPrefix: string };

/** The CLI processor on the account and model the user picked, or why there is none. */
export type CliProcessorChoice = { model: string; processor: Processor } | { unavailable: 'no_profile' };

/**
 * The CLI processor on the AI-assist account and model, or why there is
 * none: one place for the user to pick it.
 * Looked up on every call, so a change of account applies to the next run.
 */
export async function assistCliProcessor(options: CliProcessorOptions): Promise<CliProcessorChoice> {
  const { profileId, model, effort } = await assist.getSettings();
  if (!profileId || !model) return { unavailable: 'no_profile' };
  return { model, processor: createCliProcessor({ profileId, model, effort, ...options }) };
}
