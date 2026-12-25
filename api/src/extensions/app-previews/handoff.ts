import { hestiaNoticeText } from '../../contract/hestiaNotice.js';
import { prompt } from '../../i18n/index.js';
import type { ModuleHost, ModuleSendOutcome } from '../../module-host/types.js';
import { afterSeenOf, previewTicketIds, type PreviewRecord } from '../../contract/appPreviews.js';
import type { ProjectWorkflow, ResolvedWorkflow } from '../../contract/workflow.js';

// Since 2026-12-05 (ADR 0099, 一個通過) what starts it is the ticket's own
// 通過 (the ledger hands it on: index.ts ticketsPassed), or an older app's
// 沒問題 (POST /:id/seen); the message says 通過 either way.
// 沒問題，開始測試 really starts them (2026-11-22, the user: 「點擊開始測試是真的
// 會開始嗎」; docs/specs/app-previews.md §3): once a build is marked seen, the
// conversation of each of its tickets (a group's every one, each conversation
// once; 2026-11-22) belongs to now (ModuleHost.tickets.session — the
// ledger's: the one working on it, else its worktree's opener, else the
// latest it is in) is sent a message as the user's, through Hestia's own
// send (ModuleHost.sessions.send, as the ledger sends an answer): run the tap tests of what it changed, then
// land. Nothing is started: no ticket, no conversation known, no CLI
// running or one waiting on a prompt (held), or a send that failed — the
// gate is open all the same (seen.json), and the next turn there finds it;
// the app says 「你確認過了，等 AI 開始測試」 until a heavy job runs for it.
// Never in the way of the press.
// What it is asked to run is the repo's own workflow's
// (ModuleHost.workflows): its tests on a
// confirm, then its way to land; a confirm whose tests run after the merge
// (`confirm.order: after-land`, Hestia's own since 2026-11-23, ADR 0097: the
// user, 「如果這個時候可以最快速讓某個工作區完成合併上線反而是重要的」) only
// to land now — they run on main afterwards (Hestia's: merge-checks.yml,
// reported by scripts/tap-verify.mjs); a repo declaring no confirm is asked only to
// land (「沒問題，送出」), one with neither is told nothing.
// The message is tagged as Hestia's notice (contract/hestiaNotice.ts,
// `preview.confirmed`): the chat shows it as one, not as the user's words.

/** What came of telling it: typed in, queued behind a reply, to be found later, or nobody to tell. */
export type SeenHandoff = 'sent' | 'queued' | 'later' | 'none';

export type SeenHandoffDeps = {
  session?: NonNullable<ModuleHost['tickets']>['session'];
  send?: ModuleHost['sessions']['send'];
  /** The workflow of the worktree's repo (ModuleHost.workflows.of); absent: nothing to ask for. */
  workflow?: (folder: string) => Promise<ResolvedWorkflow>;
};

const OUTCOME: Record<ModuleSendOutcome['status'], (outcome: ModuleSendOutcome) => SeenHandoff> = {
  sent: (outcome) => (outcome.status === 'sent' && outcome.queued ? 'queued' : 'sent'),
  held: () => 'later',
  not_running: () => 'later',
  failed: () => 'later',
};

/**
 * The message for the conversation (prompts/appPreviews.json), tagged as
 * Hestia's notice, by what the workflow declares: its tests, then land; land
 * now, its tests after the merge on main (confirm.order after-land); only
 * land; null when it declares neither, or no preview to rebuild.
 */
export function seenMessage(record: Pick<PreviewRecord, 'label' | 'branch' | 'builtAt' | 'refs'>, workflow: ProjectWorkflow): string | null {
  const { preview, confirm, land } = workflow;
  if (!preview || afterSeenOf(workflow) === 'look') return null;
  const landStep = land ? prompt('appPreviews.seen.landRun', { land: land.run }) : prompt('appPreviews.seen.landOwnRules');
  // Its tickets' numbers first, then its name (ADR 0100): 「Q-T128 標題」.
  const title = record.refs?.length ? `${record.refs.join(prompt('appPreviews.seen.refsJoin'))} ${record.label}` : record.label;
  const values = { title, branch: record.branch, built: record.builtAt, landStep, previewBuild: preview.build };
  const confirmValues = confirm ? { ...values, confirmRun: confirm.run, confirmPick: confirm.pick ?? prompt('appPreviews.seen.pickAny') } : null;
  const text = !confirmValues
    ? prompt('appPreviews.seen.land', values)
    : confirm?.order === 'after-land' ? prompt('appPreviews.seen.landFirst', confirmValues) : prompt('appPreviews.seen.start', confirmValues);
  return hestiaNoticeText({ kind: 'preview.confirmed' }, text);
}

const TOLD_RANK: Record<SeenHandoff, number> = { sent: 3, queued: 2, later: 1, none: 0 };

/**
 * Tells the conversation of every ticket of `record` (previewTicketIds: a
 * group's each one, 2026-11-22 「一組沒有主從」) that the person said 沒問題
 * for this build — each conversation once, however many of the group's
 * tickets it holds. What came of it: the best of them (one told is told).
 */
export async function tellSeen(record: Pick<PreviewRecord, 'ticket' | 'tickets' | 'label' | 'branch' | 'builtAt' | 'worktree' | 'refs'>, deps: SeenHandoffDeps): Promise<SeenHandoff> {
  const tickets = previewTicketIds(record);
  if (!tickets.length || !deps.session || !deps.send || !deps.workflow) return 'none';
  try {
    const message = seenMessage(record, (await deps.workflow(record.worktree)).workflow);
    if (!message) return 'none';
    const sessions = new Map<string, string>();
    for (const ticket of tickets) {
      const sessionId = await deps.session(ticket).catch(() => null);
      if (sessionId && !sessions.has(sessionId)) sessions.set(sessionId, ticket);
    }
    let best: SeenHandoff = 'none';
    for (const [sessionId, ticket] of sessions) {
      const told = await deps.send(sessionId, message).then((outcome) => OUTCOME[outcome.status](outcome), (error: unknown) => {
        console.error('[app-previews] telling the conversation failed', error);
        return 'later' as const;
      });
      console.log(`[app-previews] seen ticket=${ticket} session=${sessionId} -> ${told}`);
      if (TOLD_RANK[told] > TOLD_RANK[best]) best = told;
    }
    return best;
  } catch (error) {
    console.error('[app-previews] telling the conversation failed', error);
    return 'later';
  }
}
