import {
  DEPLOY_TIMELINE_VERSION, MAX_PULL_REQUEST_COMMITS, deployIsUp,
  type Deploy, type DeployPullRequest, type DeployTicket, type DeployTimelineReport, type PlannedChange, type RunningVersion,
} from '../../contract/deployTimeline.js';
import { workId } from '../../contract/workStages.js';
import type { ModuleMergedPullRequest, ModuleSeenChange, ModuleTicketBrief } from '../../module-host/types.js';
import { groupDeploys, type DeployLog } from '../../contract/deployLog.js';
import { githubRepo, pullRequestPage } from '../../contract/forgePages.js';
import { readStagesOf, type WorkStagesSource } from './stages.js';
import { COMMIT_SHA, sameCommit } from '../../contract/commits.js';

// The timeline as the app gets it (contract/deployTimeline.ts), put
// together from what the host can see: the deploy log (ModuleHost.deploys.log,
// its lines read with contract/deployLog.ts), git's merge
// commits for each deploy's range and for what is merged after the commit
// up now (the pull requests), and the module host's tickets — which a pull
// request carried (the ledger's delivery records), what was said 沒問題 for
// (app-previews' seen) — and how far each pull request has gone through
// its four stages (stages.ts, dev-platform's work-stages; nothing until
// that can be read). Each part that can't be told is left empty, the
// rest stands.

/** At most this many deploys, newest first: a few days of merges. */
export const MAX_DEPLOYS = 40;

export type TimelineDeps = {
  project: string;
  log: () => Promise<DeployLog>;
  /** The checkout the deploys come from; null when unknown (no pull requests then). */
  dir: () => Promise<string | null>;
  merges?: (folder: string, from: string | null, to: string) => Promise<ModuleMergedPullRequest[] | null>;
  /** Whether `ref` has `commit` (git). */
  contains?: (folder: string, ref: string, commit: string) => Promise<boolean>;
  ticketsOf?: (pr: { number: number; branch: string }) => Promise<ModuleTicketBrief[]>;
  /** The commits a merge brought (git), for a pull request no ticket carried. */
  mergeCommits?: (folder: string, merge: string, max: number) => Promise<{ commits: { sha: string; subject: string }[]; more: number } | null>;
  /**
   * The checkout's remote address (its `origin`, else its first; null: none),
   * what a pull request's page and the work's repo come from. Asked once a
   * request, however many pull requests it shows.
   */
  remoteOf?: (folder: string) => Promise<string | null>;
  about?: (ids: readonly string[]) => Promise<ModuleTicketBrief[]>;
  seen?: () => Promise<ModuleSeenChange[]>;
  /** The default branch as last fetched (deploy-reports fetches as it brings the main checkout up). */
  upstream?: string;
  /** How far each work has gone (stages.ts); absent: nothing to read it from. */
  stages?: WorkStagesSource;
};


// What one request reads of the checkout once, whatever it shows: where it
// is, and its remote (asked the first time a part needs it).
type Checkout = { dir: string | null; remote: () => Promise<string | null> };

function checkoutOf(deps: TimelineDeps, dir: string | null): Checkout {
  let remote: Promise<string | null> | null = null;
  return {
    dir,
    remote: () => (remote ??= dir && deps.remoteOf ? deps.remoteOf(dir).catch(() => null) : Promise.resolve(null)),
  };
}

async function pullRequestsOf(deps: TimelineDeps, checkout: Checkout, from: string | null, to: string): Promise<DeployPullRequest[]> {
  const { dir } = checkout;
  if (!dir || !deps.merges) return [];
  const merges = (await deps.merges(dir, from, to).catch(() => null)) ?? [];
  return Promise.all(merges.map(async (merge) => {
    const pr: DeployPullRequest = {
      number: merge.number, branch: merge.branch, title: merge.title, commit: merge.commit, mergedAt: merge.mergedAt,
      tickets: deps.ticketsOf ? (await deps.ticketsOf({ number: merge.number, branch: merge.branch }).catch(() => [])).map(ticketOf) : [],
    };
    return pr.tickets.length ? pr : { ...pr, ...(await outsideDetails(deps, checkout, dir, pr)) };
  }));
}

// Sent from outside the ledger (no ticket says what it was): its commits and its page, as git and the remote tell.
async function outsideDetails(deps: TimelineDeps, checkout: Checkout, dir: string, pr: DeployPullRequest): Promise<Pick<DeployPullRequest, 'commits' | 'moreCommits' | 'url'>> {
  const [brought, remote] = await Promise.all([
    deps.mergeCommits ? deps.mergeCommits(dir, pr.commit, MAX_PULL_REQUEST_COMMITS).catch(() => null) : null,
    checkout.remote(),
  ]);
  const url = remote ? pullRequestPage(remote, pr.number) : null;
  return {
    ...(brought ? { commits: brought.commits, moreCommits: brought.more } : {}),
    ...(url ? { url } : {}),
  };
}

const ticketOf = (ticket: ModuleTicketBrief): DeployTicket => ({
  id: ticket.id, title: ticket.title, project: ticket.project, session: ticket.session,
  ...(ticket.quote !== undefined ? { quote: ticket.quote } : {}),
  ...(ticket.state ? { state: ticket.state } : {}),
  ...(ticket.sessionNo !== undefined ? { sessionNo: ticket.sessionNo } : {}),
  ...(ticket.ref !== undefined ? { ref: ticket.ref } : {}),
});

// Each pull request's stages, when the source knows its work (`<owner>/<repo>#<N>`): one read for them all.
async function addStages(deps: TimelineDeps, checkout: Checkout, prs: readonly DeployPullRequest[]): Promise<void> {
  if (!deps.stages || !checkout.dir || !prs.length) return;
  const remote = await checkout.remote();
  const repo = remote ? githubRepo(remote) : null;
  if (!repo) return;
  const known = await readStagesOf(deps.stages, [...new Set(prs.map((pr) => workId(repo, pr.number)))]);
  for (const pr of prs) {
    const stages = known.get(workId(repo, pr.number));
    if (stages) pr.stages = stages;
  }
}

/** Whether the app's web files (`running`, its commit) are the live ones, older, or newer. */
export async function runningVersion(deps: TimelineDeps, dir: string | null, live: string | null, running: string): Promise<RunningVersion> {
  if (!live) return { commit: running, state: 'unknown' };
  if (sameCommit(live, running)) return { commit: running, state: 'current' };
  if (!dir || !deps.contains) return { commit: running, state: 'unknown' };
  if (await deps.contains(dir, live, running).catch(() => false)) return { commit: running, state: 'older' };
  if (await deps.contains(dir, running, live).catch(() => false)) return { commit: running, state: 'newer' };
  return { commit: running, state: 'unknown' };
}

export async function buildTimeline(deps: TimelineDeps, running: string | null = null): Promise<DeployTimelineReport> {
  const log = await deps.log();
  const empty: DeployTimelineReport = { version: DEPLOY_TIMELINE_VERSION, project: deps.project, host: null, unread: null, deploys: [], queued: [], planned: [], live: null };
  if ('unread' in log) return { ...empty, unread: log.unread };
  const dir = await deps.dir();
  const checkout = checkoutOf(deps, dir);
  const grouped = groupDeploys(log.lines).slice(0, MAX_DEPLOYS);
  const deploys: Deploy[] = await Promise.all(grouped.map(async (deploy) => ({ ...deploy, pullRequests: await pullRequestsOf(deps, checkout, deploy.from, deploy.to) })));
  // Up now: the newest deploy that left its commit up; else what the newest one put back.
  const up = deploys.find((deploy) => deployIsUp(deploy.result));
  const putBack = deploys[0] && !up ? deploys[0].from : null;
  const live = up ? { commit: up.to, at: up.at } : putBack ? { commit: putBack, at: deploys[0]!.at } : null;
  // Merged since, waiting for a deploy — less those a deploy after the one up already carries (under way, failed: it says where they are).
  const after = deploys.slice(0, up ? deploys.indexOf(up) : deploys.length);
  const carried = new Set(after.flatMap((deploy) => deploy.pullRequests.map((pr) => pr.number)));
  const queued = live ? (await pullRequestsOf(deps, checkout, live.commit, deps.upstream ?? 'origin/main')).filter((pr) => !carried.has(pr.number)) : [];
  await addStages(deps, checkout, [...deploys.flatMap((deploy) => deploy.pullRequests), ...queued]);
  // Said 沒問題, not merged yet: none of its tickets in a deploy or the queue.
  const merged = new Set([...deploys.flatMap((deploy) => deploy.pullRequests), ...queued].flatMap((pr) => pr.tickets.map((ticket) => ticket.id)));
  const seen = deps.seen ? await deps.seen().catch(() => []) : [];
  const briefs = new Map((deps.about ? await deps.about([...new Set(seen.flatMap((change) => change.tickets))]).catch(() => []) : []).map((ticket) => [ticket.id, ticketOf(ticket)]));
  const planned: PlannedChange[] = seen
    .filter((change) => !change.tickets.some((id) => merged.has(id)))
    .map((change) => ({
      id: change.id, label: change.label, seenAt: change.seenAt,
      tickets: change.tickets.map((id) => briefs.get(id) ?? { id, title: change.label, project: null, session: null }),
    }));
  const report: DeployTimelineReport = { ...empty, host: log.lines.at(-1)?.host ?? null, deploys, queued, planned, live };
  if (running && COMMIT_SHA.test(running)) report.running = await runningVersion(deps, dir, live?.commit ?? null, running);
  return report;
}
