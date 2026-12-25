import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readWorkStages, readWorkStagesFile, type WorkStages } from '../../contract/workStages.js';

// The one adapter to how far each work has gone (dev-platform's
// work-stages, docs/specs/work-stages.md there; contract/workStages.ts):
// dev-platform puts it together from every host's heavy-run and fleet
// and writes one file each minute (`work-stages`; only on the hosts
// that run it). The source is a port the module is given
// (`WorkStagesSource`); main.ts gives it that file (fileWorkStages), and a
// host without the file has no cells, nothing else changes. Whatever the source gives is checked here (readWorkStages:
// version 1, fields it doesn't know left out); a source that fails is as
// none.

/** Gives what it knows of these works (`<owner>/<repo>#<N>`), as raw JSON values, any order; those it doesn't know left out. */
export type WorkStagesSource = (works: readonly string[]) => Promise<readonly unknown[]>;

/** Nothing to read it from yet (dev-platform's reader isn't there). */
export const NO_WORK_STAGES: WorkStagesSource = async () => [];

/** The works asked for that the source knows, by id. */
export async function readStagesOf(source: WorkStagesSource, works: readonly string[]): Promise<Map<string, WorkStages>> {
  const found = new Map<string, WorkStages>();
  if (!works.length) return found;
  const raw = await source(works).catch(() => []);
  const asked = new Set(works);
  for (const each of raw) {
    const work = readWorkStages(each);
    if (work && asked.has(work.work) && !found.has(work.work)) found.set(work.work, work);
  }
  return found;
}

/** dev-platform's file of every work: $WORK_STAGES_FILE, else where `work-stages path` says. */
export function workStagesFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.WORK_STAGES_FILE || path.join(os.homedir(), '.local/state/dev-platform/work-stages/works.json');
}

/** The works in that file (missing or unreadable: none). */
export function fileWorkStages(file: string): WorkStagesSource {
  return async () => {
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return [];
    try { return readWorkStagesFile(JSON.parse(text)); } catch { return []; }
  };
}
