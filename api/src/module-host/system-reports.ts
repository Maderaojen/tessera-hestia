// A module's report of a problem in Hestia itself, written as a technical
// ticket of Hestia's own (ModuleHost.tickets.report): the notice log's
// nightly analysis today (extensions/notice-log/analyze.ts). The module
// that keeps tickets answers (a module's `systemReport`, types.ts — the
// ledger's, into the project holding Hestia); the first registered one
// does. None registered (the ledger removed): null, and the reporting
// module keeps to its own files.

import { answerRegistry } from '../answer-registry/index.js';
import type { ModuleSystemReport, ModuleSystemReportOutcome } from './types.js';

type Answer = (report: ModuleSystemReport) => Promise<ModuleSystemReportOutcome>;
const answers = answerRegistry<Answer>();

/** Adds `answer` until the returned function is called. */
export const addSystemReports = answers.add;

/** The first answer's outcome; null when none is registered. Rejects as the answer does. */
export async function systemReportTo(report: ModuleSystemReport): Promise<ModuleSystemReportOutcome | null> {
  const answer = answers.all()[0];
  return answer ? answer(report) : null;
}
