import type { DeployLog } from '../../contract/deployLog.js';
import type { DeployResult } from '../../contract/deployTimeline.js';
import type { ResolvedWorkflow } from '../../contract/workflow.js';
import type { ForgeAdapter } from '../../git/pr-checks.js';

// How a branch's work goes up: its repo's workflow, its pull request, its
// approval, and what is deployed.
// Part of the module host's types: modules reach it through ../types.ts.

/**
 * The workflow in effect for the repo holding a folder (its own
 * `hestia.workflow.json` as its default branch has it, else the default;
 * contract/workflow.ts, src/project-workflow/): what preview, confirm,
 * tests, landing and steps it declares. Never fails: unreadable is the
 * default with its `problems`. Version 4 (2026-11-22, only added;
 * optional — without it a module uses the default from what it sees).
 */
export type ModuleWorkflowsPort = {
  of(folder: string): Promise<ResolvedWorkflow>;
};

/**
 * What the host can see and do of a branch's pull request, the forge's
 * adapter's own (src/git/pr-checks.ts ForgeAdapter, ADR 0088): `checks`
 * (`unknown` whenever it can't tell; `cancelled` no verdict, never a
 * failure), `find` (whether it has one and its head, its auto-merge and
 * GitHub's mergeStateStatus), `rearm` (auto-merge off and on again),
 * `rerun` (the named checks' failed and cancelled jobs, ADR 0122),
 * `disableAuto`. Absent: switched off (HESTIA_PR_CHECKS=off). Only
 * `checks` is required of a test's host.
 */
export type ModulePullRequestsPort = Pick<ForgeAdapter, 'checks'> & Partial<Pick<ForgeAdapter, 'find' | 'rearm' | 'rerun' | 'disableAuto'>>;

/**
 * tessera-fleet's 等人確認 (its docs/plans/registration.md stage 8): the
 * person's 通過 for `commit` as an approval from the ticket system
 * (`tessera-approvals approve --source ledger`; src/host-load/tessera-queue.ts),
 * run in the main checkout of the repo `folder` (the build's worktree) is
 * in — since 2026-12-12 (ADR 0107), so a worktree parked meanwhile is
 * approved all the same: `folder` gone, the project's repo that has
 * `commit` (git/main-checkout.ts). `approved`: an approval was
 * written; `nothing`: the project declares none a ticket system may give;
 * `unavailable`: no tessera-fleet on this host. Rejects when it fails.
 * Version 4 (2026-12-10, only added; optional: without it nothing is approved).
 */
export type ModuleApprovalsPort = {
  approve(commit: string, folder: string): Promise<'approved' | 'nothing' | 'unavailable'>;
};

/**
 * What the checkout at `folder`'s project has up on dev now: what the
 * host's deploy tool (dev-platform rollout since 2026-12-21, ADR 0132;
 * src/deploys/rollout.ts, the one adapter to its history; host-deploy's
 * log before) has up from it — its commit, when that line was written and how (`live`,
 * `verifying`, `unverified` — up; otherwise put back: the commit is the one
 * still up); null when neither can say. Version 4 (2026-12-15, ADR 0122, only added; optional), for
 * the ledger: a merged ticket whose commit is up goes live from that fact.
 * 2026-12-15, only added: `log` and `dir` (optional), for the deploy
 * timeline — the deploy log the deploy tool keeps for its project `name`
 * (its lines of that project, or why it can't be read; the lines are
 * contract/deployLog.ts's) and the checkout it deploys `name` from (null
 * when the adapter can't say). 2026-12-19, only
 * added: `name` (optional), the deploy tool's name for this backend's
 * checkout, the `name` `log` and `dir` take for it (the adapter decides). 2026-12-19: `live` no longer reads the forge's
 * deployments of a `fleet-web` target (that target is gone). 2026-12-23,
 * only added: `of` (optional), the log of the project whose checkout is at
 * `folder` (as `live` finds it), or why it can't be read — `missing`, the
 * deploy tool has none for it — for the ledger, which reads every deploy's
 * end from it (ADR 0134); without it, `live` alone.
 */
export type ModuleDeploysPort = {
  live(folder: string): Promise<{ commit: string; at: string; result: DeployResult } | null>;
  name?: string;
  log?(name: string): Promise<DeployLog>;
  of?(folder: string): Promise<DeployLog>;
  dir?(name: string): Promise<string | null>;
};
