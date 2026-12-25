import type { DeployLog } from '../../contract/deployLog.js';
import { DEPLOY_TIMELINE_CAPABILITY, DEPLOY_TIMELINE_MODULE_ID } from '../../contract/deployTimeline.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { fileWorkStages, workStagesFile, type WorkStagesSource } from './stages.js';
import { createDeployTimelineRouter, ROUTE_PATH } from './router.js';

// 上線時間線 (docs/specs/deploy-timeline.md「移除方式」; the user: 「我現在根本
// 不知道誰已經上線，時間續長怎樣」): this host's dev deploys — when each went
// live, the pull requests and tickets it carried, what failed or still
// waits — and whether the asking app runs the latest live web files. A
// built-in module (ADR 0070) on the module host's ports: the deploys come
// from the deploy tool's record (deploys.log and deploys.dir; the core's
// deploys/rollout.ts is the one adapter to it), the pull requests
// from git's merge commits (git.mergedPullRequests), their tickets and what
// was said 沒問題 from the modules that keep them (tickets.ofPullRequest,
// tickets.about, tickets.seen). The log's name is the deploy tool's name for
// this backend's checkout, as the host's deploys port gives it (deploys.name;
// the adapter decides it). How far
// each pull request has gone through its four stages is dev-platform's
// work-stages file (stages.ts; a host without it shows no cells).
// Taking it out is this folder, its test folder and its line in main.ts;
// the app then shows no timeline (no capability), and
// contract/deployTimeline.ts and the app's features/deploy-timeline can
// follow.

type Remotes = (folder: string) => Promise<{ name: string; url: string }[] | null>;
// The checkout's `origin` (else its first remote): what a pull request's
// page and the work's repo come from (timeline.ts asks it once a request).
function remoteFrom(remotes: Remotes) {
  return async (folder: string): Promise<string | null> => {
    const all = (await remotes(folder)) ?? [];
    return (all.find((each) => each.name === 'origin') ?? all[0])?.url ?? null;
  };
}

/**
 * `name`, `log`, `dir`: which project's deploy log, and where it and its
 * checkout are read from (by default the host's deploys.name, deploys.log
 * and deploys.dir; a host without them: no log). `stages`: where how far each work has gone
 * is read from (stages.ts); by default dev-platform's work-stages file.
 */
export type DeployTimelineOptions = {
  name?: string;
  log?: (name: string) => Promise<DeployLog>;
  dir?: (name: string) => Promise<string | null>;
  upstream?: string;
  stages?: WorkStagesSource;
};

export function createDeployTimelineModule(host: ModuleHost, options: DeployTimelineOptions = {}): HestiaModule {
  const name = options.name ?? host.deploys?.name ?? '';
  const readLog = options.log ?? host.deploys?.log;
  const readDir = options.dir ?? host.deploys?.dir;
  const router = createDeployTimelineRouter({
    project: name,
    log: () => (readLog && name ? readLog(name) : Promise.resolve<DeployLog>({ unread: 'missing' })),
    dir: () => (readDir && name ? readDir(name) : Promise.resolve(null)),
    ...(host.git.mergedPullRequests ? { merges: host.git.mergedPullRequests } : {}),
    ...(host.git.landing ? { contains: host.git.landing.contains } : {}),
    ...(host.git.mergeCommits ? { mergeCommits: host.git.mergeCommits } : {}),
    ...(host.git.remotes ? { remoteOf: remoteFrom(host.git.remotes) } : {}),
    stages: options.stages ?? fileWorkStages(workStagesFile()),
    ticketsOf: host.tickets.ofPullRequest,
    about: host.tickets.about,
    seen: host.tickets.seen,
    ...(options.upstream ? { upstream: options.upstream } : {}),
  });
  return { id: DEPLOY_TIMELINE_MODULE_ID, capabilities: [DEPLOY_TIMELINE_CAPABILITY], routes: [{ path: ROUTE_PATH, router }] };
}
