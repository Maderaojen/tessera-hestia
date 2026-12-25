import { DEPLOY_RESULTS, deployIsUp, type Deploy, type DeployLogMissing, type DeployResult } from './deployTimeline.js';
import { COMMIT_SHA } from './commits.js';

// The deploy log as Hestia reads it: its line format and what its lines
// make, pure — nothing is read or run here. The format is v1 of
// dev-platform's deploy log (first host-deploy's, its README 「部署紀錄」;
// rollout's history has the same fields). The backend's adapter
// (api/src/deploys/rollout.ts) reads rollout's history into these lines, the
// only place that knows rollout; a built-in module gets what it reads
// through ModuleHost.deploys (ADR 0070), and puts it together with these.
//
// Format v1, one JSON line per state change, appended:
//   {"v":1,"at":ISO,"host":"quasar","project":"<name>","from":sha|null,"to":sha,
//    "result":"live|verifying|unverified|retrying|rolled_back|broken","started":ISO,
//    "event"?:"…","step"?:"build|health|verify","tries"?:N}
// A deploy goes through several (verifying → live; each re-verify one
// more): the lines with the same `to` and `started` are one deploy, its
// latest line its state. A line of another `v`, or not JSON, is skipped
// (counted). The compatibility test reads a sample of the real format
// (api/test/fixtures/deploy-log/deploys.v1.jsonl).

export const DEPLOY_LOG_VERSION = 1;

/** One line of the log, as Hestia reads it. */
export type DeployLine = {
  at: string; host: string | null; project: string; from: string | null; to: string;
  result: DeployResult; started: string; step?: string;
};

/** A project's lines of the log (and how many lines were skipped), or why it couldn't be read. */
export type DeployLog = { lines: DeployLine[]; skipped: number } | { unread: DeployLogMissing };

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** One line, or null when it isn't a v1 line Hestia understands. */
export function parseDeployLine(raw: string): DeployLine | null {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const line = value as Record<string, unknown>;
  if (line.v !== DEPLOY_LOG_VERSION) return null;
  const { at, project, to, started, result } = line;
  if (!isText(at) || !isText(project) || !isText(to) || !COMMIT_SHA.test(to) || !isText(started)) return null;
  if (!(DEPLOY_RESULTS as readonly unknown[]).includes(result)) return null;
  const from = isText(line.from) && COMMIT_SHA.test(line.from) ? line.from : null;
  return {
    at, project, to, started, from, result: result as DeployResult,
    host: isText(line.host) ? line.host : null,
    ...(isText(line.step) ? { step: line.step } : {}),
  };
}

export function parseDeployLog(text: string): { lines: DeployLine[]; skipped: number } {
  const lines: DeployLine[] = [];
  let skipped = 0;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    const line = parseDeployLine(raw);
    if (line) lines.push(line);
    else skipped += 1;
  }
  return { lines, skipped };
}

/** The deploys the lines make, newest first (by when each started), each as its latest line has it; no pull requests yet. */
export function groupDeploys(lines: readonly DeployLine[]): Deploy[] {
  const byId = new Map<string, Deploy>();
  for (const line of [...lines].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const id = `${line.to}@${line.started}`;
    const before = byId.get(id);
    byId.set(id, {
      id, to: line.to, from: line.from ?? before?.from ?? null, started: line.started, at: line.at, result: line.result,
      ...(line.step ? { step: line.step } : {}), pullRequests: [],
    });
  }
  return [...byId.values()].sort((a, b) => Date.parse(b.started) - Date.parse(a.started));
}

/** The commit a deploy log says is up now, with when and how (its newest line: `to` when that is up, else `from`); null: none known. */
export function liveOf(lines: readonly DeployLine[]): { commit: string; at: string; result: DeployResult } | null {
  const newest = [...lines].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (!newest) return null;
  if (deployIsUp(newest.result)) return { commit: newest.to, at: newest.at, result: newest.result };
  return newest.from ? { commit: newest.from, at: newest.at, result: newest.result } : null;
}
