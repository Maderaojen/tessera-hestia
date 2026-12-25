import type { NoticeFinding, NoticeFindingsResponse } from '../../contract/noticeLog.js';
import { dayBefore, type Journal } from './journal.js';
import { disputedNotices, noticeIdsSeen, runRules } from './rules.js';

// One pass of the rules (rules.ts) on the host's schedule: over yesterday's
// and today's journal (a wait across midnight is seen whole), what they
// haven't found before (by rule and key, in those days' findings) added to
// today's findings; then the days past the retention go. A dispute
// (「這則不對」) is snapshotted at once as well (snapshotDisputes).

export type ReconcileDeps = {
  journal: Journal;
  now?: () => Date;
};

/** Yesterday's and today's journal, and what their findings already hold (rule|key). */
async function recentDays(journal: Journal) {
  const today = journal.today();
  const days = [dayBefore(today), today];
  const lines = (await Promise.all(days.map((day) => journal.read(day)))).flat();
  const before = (await Promise.all(days.map((day) => journal.findings(day)))).flat();
  return { lines, seen: new Set(before.map((finding) => `${finding.rule}|${finding.key}`)) };
}

export async function reconcileOnce(deps: ReconcileDeps): Promise<NoticeFinding[]> {
  const now = (deps.now ?? (() => new Date()))();
  const { lines, seen } = await recentDays(deps.journal);
  const findings = runRules({ lines, now }, seen);
  if (findings.length) await deps.journal.addFindings(findings);
  await deps.journal.prune();
  return findings;
}

/**
 * Right when the app reports 「這則不對」: the dispute's snapshot (rule
 * notice.disputed) into today's findings, not waiting for the next pass
 * (which would find it too, and leaves it, found once by its key).
 */
export async function snapshotDisputes(deps: ReconcileDeps): Promise<NoticeFinding[]> {
  const foundAt = (deps.now ?? (() => new Date()))().toISOString();
  const { lines, seen } = await recentDays(deps.journal);
  const findings = disputedNotices({ lines, now: new Date(foundAt) })
    .filter((finding) => !seen.has(`${finding.rule}|${finding.key}`))
    .map((finding) => ({ ...finding, foundAt }));
  if (findings.length) await deps.journal.addFindings(findings);
  return findings;
}

/** A day's findings and the notice ids reported that day, as the read endpoint and the command give them. */
export async function findingsOfDay(journal: Journal, day: string): Promise<NoticeFindingsResponse> {
  const [findings, lines] = await Promise.all([journal.findings(day), journal.read(day)]);
  return { day, findings, noticeIdsSeen: noticeIdsSeen(lines) };
}
