import { randomUUID } from 'node:crypto';
import { PROCESSOR_CONTRACT_VERSION, type Processor, type ProcessorOutcome, type ProcessorParse, type ProcessorRequest } from '../../contract/processor.js';
import type { ModuleCliRun } from '../../module-host/types.js';
import { RECAP_RUN_TIMEOUT_MS } from './constants.js';
import type { RecapRunResult } from './ports.js';
import { parseRecapOutput, RECAP_OUTPUT_JSON_SCHEMA, type RecapOutput } from './schema.js';

// One recap batch: a request to the
// CLI processor (ModuleHost.processors.cliOn; docs/specs/processor-contract.md),
// the first task to use it. The conversation it is given is untrusted; how
// the CLI is held to no tools, no writes and no record is the processor's,
// and so is refusing a runtime that can't run one (runner_unavailable).

/** How the recaps' runs go: their own empty folder, timeout and log prefix (ModuleHost.processors.cliOn). */
export function recapRunConfig(runnerDir: string): Omit<ModuleCliRun, 'profileId' | 'model' | 'effort'> {
  return { runnerDir, timeoutMs: RECAP_RUN_TIMEOUT_MS, logTag: 'recap', tmpPrefix: 'hestia-recap-' };
}

export const parseRecap: ProcessorParse<RecapOutput> = (raw) => {
  const parsed = parseRecapOutput(raw);
  return parsed.ok ? { ok: true, value: parsed.output } : parsed;
};

/** A processor's outcome as a recap batch's result; a CLI never answers `pending`. */
export function toRecapResult(outcome: ProcessorOutcome<RecapOutput>): RecapRunResult {
  if (outcome.status === 'done') return { ok: true, output: outcome.output };
  if (outcome.status === 'pending') return { ok: false, code: 'run_failed' };
  return { ok: false, code: outcome.code, ...('until' in outcome ? { until: outcome.until } : {}), ...(outcome.params ? { params: outcome.params } : {}) };
}

/** Runs one batch on the processor (an account's CLI, its timeout recapRunConfig's); never throws. */
export async function runRecapBatch(processor: Processor, prompt: string): Promise<RecapRunResult> {
  const request: ProcessorRequest = {
    contractVersion: PROCESSOR_CONTRACT_VERSION,
    jobId: randomUUID(),
    task: { kind: 'conversation-recap', outputVersion: 1 },
    prompt,
    outputSchema: RECAP_OUTPUT_JSON_SCHEMA,
  };
  try {
    return toRecapResult(await processor.run(request, { parse: parseRecap }));
  } catch (err) {
    console.error('[recap] run failed', err);
    return { ok: false, code: 'run_failed' };
  }
}
