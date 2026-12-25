import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWorkflow, WORKFLOW_FILE, type ResolvedWorkflow } from '../../src/contract/workflow.js';

// ModuleHost.workflows for a test (src/project-workflow/ reads a real repo):
// Hestia's own hestia.workflow.json at the repo's top, as a host on this repo
// would resolve it, or the default of a repo with only the given tools.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Whether Hestia's own workflow is here: the public copy of the backend has none, and skips the tests about it. */
export const hasHestiaWorkflow = existsSync(path.join(ROOT, WORKFLOW_FILE));

/** Hestia's own workflow, as resolved for a repo with its land.sh and the shared land. */
export function hestiaWorkflow(): ResolvedWorkflow {
  const json = JSON.parse(readFileSync(path.join(ROOT, WORKFLOW_FILE), 'utf8')) as unknown;
  return resolveWorkflow({ json }, { landScript: true, landCommand: true });
}

/** ModuleHost.workflows answering every folder with `resolved` (Hestia's own unless given). */
export function workflowsOf(resolved: ResolvedWorkflow = hestiaWorkflow()): { of: (folder: string) => Promise<ResolvedWorkflow> } {
  return { of: async () => resolved };
}
