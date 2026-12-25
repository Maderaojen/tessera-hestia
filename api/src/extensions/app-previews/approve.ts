import type { PreviewRecord } from '../../contract/appPreviews.js';
import type { ModuleHost } from '../../module-host/types.js';

// The person's 沒問題 for a preview (now its ticket's 通過, ADR 0099) is also
// an approval in tessera-fleet's sense (its docs/plans/registration.md
// stage 8, 「通用的等人確認」): a repo whose .fleet/config.json declares an
// `approvals` entry accepting the `ledger` source holds its PR checks until
// the commit carries `approval / <name>`. Hestia is one such source, and
// tessera-fleet doesn't know it: the host approves the build's commit in
// the main checkout of the preview's repo — since 2026-12-12 (ADR 0107),
// so a worktree parked meanwhile is approved too (ModuleHost approvals: `tessera-approvals approve
// --source ledger`, the host's adapter to tessera-fleet), and it approves
// whatever that project file lets a ticket system approve (nothing
// declared: it does nothing and says so). Alongside the hand-off
// (handoff.ts), never in its way: the press answers first, a host without
// tessera-fleet's approvals, a build of uncommitted changes (an approval belongs to a commit)
// or a failure is only logged. What the person sees is unchanged.

/** What came of it: approved (tessera-fleet wrote it), nothing to approve, skipped (the host can't approve, or a dirty build), failed. */
export type PreviewApproval = 'approved' | 'nothing' | 'skipped' | 'failed';

/** The host's approver (ModuleHost approvals.approve); absent: the host has none. */
export type ApproveDeps = { approve?: NonNullable<ModuleHost['approvals']>['approve'] };

/** The host's approval of the build's commit (run in its repo's main checkout). Never throws. */
export async function approveBuild(record: Pick<PreviewRecord, 'commit' | 'dirty' | 'worktree' | 'branch'>, deps: ApproveDeps): Promise<PreviewApproval> {
  if (record.dirty || !record.commit) {
    console.log(`[app-previews] approve branch=${record.branch} -> skipped (built with uncommitted changes)`);
    return 'skipped';
  }
  try {
    const answer = deps.approve ? await deps.approve(record.commit, record.worktree) : 'unavailable';
    if (answer === 'unavailable') {
      console.log(`[app-previews] approve branch=${record.branch} -> skipped (no tessera-fleet approvals on this host)`);
      return 'skipped';
    }
    console.log(`[app-previews] approve branch=${record.branch} commit=${record.commit.slice(0, 10)} -> ${answer}`);
    return answer;
  } catch (error) {
    console.error(`[app-previews] approve branch=${record.branch} failed`, error);
    return 'failed';
  }
}
