import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { liveOf, parseDeployLine, type DeployLine, type DeployLog } from '../contract/deployLog.js';
import type { DeployResult } from '../contract/deployTimeline.js';
import { runProgram } from '../programs/run-program.js';

// The adapter to dev-platform's rollout (deploy 2.0; its README 「輸出」:
// `rollout history <project> --json`, a documented, versioned interface):
// how the backend knows what dev has up (ModuleHost.deploys,
// module-host/ports.ts; the dev deploy timeline and the ledger's 已上線).
// Since 2026-12-21 the only way: dev runs on one host (nova since
// 2026-12-24, quasar before), deployed by rollout; host-deploy's log reader went with host-deploy. The only place in
// the backend that runs rollout or knows its words; the shell's one is
// scripts/adapters/rollout.mjs (it tells the tickets what a deploy came to).
// Decision: docs/decisions/0132-dev-deploy-behind-two-adapters.md.
//
// rollout's history lines are the deploy log's v1 lines with more
// words: the same fields (v 1; at, host, project, from, to, result,
// started, step, tries), turned into contract/deployLog.ts's lines here so
// the timeline and the ledger read one format. `failed` (stopped before the
// switch, `from` still up) reads as `rolled_back`, which says the same; a
// `held` or `staged` line is no deploy and is left out.
//
// Which project: the folder's own platform.json `id` (the contract rollout
// deploys it by; `live(folder)`), this backend's from HESTIA_ROLLOUT_PROJECT or
// the platform.json beside the release it runs from (`name`); the checkout
// whose merges the timeline lists is HESTIA_DEPLOY_CHECKOUT (`dir`: a release
// has no Git history).

/** How long one `rollout history` answer is used again (a page load asks several times). */
export const HISTORY_CACHE_MS = 5_000;
const TIMEOUT_MS = 15_000;

type Run = (command: string, args: string[]) => Promise<{ stdout: string }>;

const runFile: Run = (command, args) => runProgram(command, args, { timeoutMs: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });

/** One rollout history entry as a deploy log line (above), 'none' when it is no deploy, null when it can't be read. */
export function deployLineOf(entry: unknown): DeployLine | 'none' | null {
  if (!entry || typeof entry !== 'object') return null;
  const item = entry as Record<string, unknown>;
  if (item.result === 'held' || item.result === 'staged') return 'none';
  const result = item.result === 'failed' ? 'rolled_back' : item.result;
  return parseDeployLine(JSON.stringify({ ...item, result }));
}

/** `rollout history <project> --json` read into deploy log lines: the project's, or why it couldn't be read. */
export function rolloutHistoryReader(env: NodeJS.ProcessEnv = process.env, run: Run = runFile, now: () => number = Date.now) {
  const cache = new Map<string, { at: number; log: Promise<DeployLog> }>();
  const command = env.HESTIA_ROLLOUT_COMMAND?.trim() || 'rollout';
  async function read(project: string): Promise<DeployLog> {
    let stdout: string;
    try {
      ({ stdout } = await run(command, ['history', project, '--json']));
    } catch (error) {
      // No rollout here, or it doesn't deploy this project: there is no log, as a missing file.
      const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
      return { unread: code === 'ENOENT' || typeof code === 'number' ? 'missing' : 'unreadable' };
    }
    let entries: unknown;
    try { entries = JSON.parse(stdout); } catch { return { unread: 'unreadable' }; }
    if (!Array.isArray(entries)) return { unread: 'unreadable' };
    const lines: DeployLine[] = [];
    let skipped = 0;
    for (const entry of entries) {
      const line = deployLineOf(entry);
      if (line === 'none') continue;
      if (line && line.project === project) lines.push(line);
      else skipped += 1;
    }
    return { lines, skipped };
  }
  return (project: string): Promise<DeployLog> => {
    const kept = cache.get(project);
    if (kept && now() - kept.at < HISTORY_CACHE_MS) return kept.log;
    const log = read(project);
    cache.set(project, { at: now(), log });
    return log;
  };
}

/** The `id` of `<folder>/platform.json` (the project's rollout contract), or null. */
export async function platformIdIn(folder: string): Promise<string | null> {
  try {
    const id = (JSON.parse(await readFile(path.join(folder, 'platform.json'), 'utf8')) as { id?: unknown }).id;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

function platformIdInSync(folder: string): string | null {
  try {
    const id = (JSON.parse(readFileSync(path.join(folder, 'platform.json'), 'utf8')) as { id?: unknown }).id;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

const expandHome = (value: string) => value.replace(/^~(?=\/|$)/, os.homedir());

/**
 * ModuleHost.deploys read from rollout. `apiDir`: this backend's api/ folder; the release's platform.json is
 * beside it (its parent's), so `name` is this backend's project with no setting.
 */
export function rolloutDeploys(apiDir: string, env: NodeJS.ProcessEnv = process.env, history = rolloutHistoryReader(env)) {
  const name = env.HESTIA_ROLLOUT_PROJECT?.trim() || platformIdInSync(path.dirname(apiDir)) || '';
  const checkout = env.HESTIA_DEPLOY_CHECKOUT?.trim() ? path.resolve(expandHome(env.HESTIA_DEPLOY_CHECKOUT.trim())) : null;
  return {
    async live(folder: string): Promise<{ commit: string; at: string; result: DeployResult } | null> {
      const project = await platformIdIn(folder);
      if (!project) return null;
      const log = await history(project);
      return 'unread' in log ? null : liveOf(log.lines);
    },
    async of(folder: string): Promise<DeployLog> {
      const project = await platformIdIn(folder);
      return project ? history(project) : { unread: 'missing' };
    },
    name,
    log: history,
    async dir(project: string): Promise<string | null> {
      return project === name ? checkout : null;
    },
  };
}
