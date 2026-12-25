// How far one work has gone (dev-platform docs/specs/work-stages.md, its
// 「讀：一件工作的樣子」): a work is one pull request (`<owner>/<repo>#<N>`),
// through four stages — 改完檢查 (`change`), 合併前檢查 (`premerge`), 點擊測試
// (`e2e`; written `tap` before 2026-11-23, still read as it), 定時測試 (`scheduled`) — and its deploy. The shape is dev-platform's,
// put together there from every host's heavy-run, fleet and the deploy log;
// Hestia only reads it (the deploy timeline draws four small cells under a
// point). Version 1: fields are only added within it, and a reader ignores
// fields it doesn't know (readWorkStages below keeps only these). Times are
// Unix seconds, as heavy-run writes them.

export const WORK_STAGES_VERSION = 1;
/** The four stages, in the order a work goes through them. */
export const WORK_STAGE_NAMES = ['change', 'premerge', 'e2e', 'scheduled'] as const;
/** Old names of a stage, read as the new one (dev-platform wrote `tap` before it settled on `e2e`). */
const STAGE_ALIASES: Record<string, WorkStageName> = { tap: 'e2e' };
export type WorkStageName = (typeof WORK_STAGE_NAMES)[number];
/** `waiting` not its turn yet; `queued` waiting on a host; `stale` ran for nothing (another host didn't pass, it won't merge). */
export const WORK_STAGE_STATES = ['waiting', 'queued', 'running', 'pass', 'fail', 'skipped', 'stale'] as const;
export type WorkStageState = (typeof WORK_STAGE_STATES)[number];
export const WORK_DEPLOY_STATES = ['pending', 'live', 'failed'] as const;
export type WorkDeployState = (typeof WORK_DEPLOY_STATES)[number];

export type WorkStage = {
  stage: WorkStageName;
  state: WorkStageState;
  host?: string;
  /** heavy-run's lane (`fast`, `slow`). */
  lane?: string;
  started?: number;
  ended?: number;
  /** queued / running only, when heavy-run can tell; never a made-up number. */
  eta?: number;
  /** Split in parts (a pull request's checks on two hosts): how many, how many done. */
  parts?: number;
  done?: number;
};

/** A ticket of the work, as dev-platform has it from the ledger (`session` its name, `#89`). */
export type WorkTicket = { id: string; title: string; quote?: string; state?: string; session?: string };

export type WorkStages = {
  v: typeof WORK_STAGES_VERSION;
  /** `<owner>/<repo>#<N>`; before a pull request, `<owner>/<repo>@<branch>`. */
  work: string;
  title?: string;
  tickets: WorkTicket[];
  stages: WorkStage[];
  deploy?: { state: WorkDeployState; at?: number; eta?: number };
};

/** A work's id: its repo (`owner/repo`) and pull request. */
export function workId(repo: string, number: number): string {
  return `${repo}#${number}`;
}

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const oneOf = <T extends string>(all: readonly T[], value: unknown): value is T => typeof value === 'string' && (all as readonly string[]).includes(value);

function stageOf(raw: unknown): WorkStage | null {
  if (!raw || typeof raw !== 'object') return null;
  const each = raw as Record<string, unknown>;
  const name = typeof each.stage === 'string' ? (STAGE_ALIASES[each.stage] ?? each.stage) : each.stage;
  if (!oneOf(WORK_STAGE_NAMES, name) || !oneOf(WORK_STAGE_STATES, each.state)) return null;
  const stage: WorkStage = { stage: name, state: each.state };
  if (text(each.host)) stage.host = each.host;
  if (text(each.lane)) stage.lane = each.lane;
  for (const key of ['started', 'ended', 'eta', 'parts', 'done'] as const) if (count(each[key])) stage[key] = each[key];
  return stage;
}

function ticketOf(raw: unknown): WorkTicket | null {
  if (!raw || typeof raw !== 'object') return null;
  const each = raw as Record<string, unknown>;
  if (!text(each.id) || typeof each.title !== 'string') return null;
  const ticket: WorkTicket = { id: each.id, title: each.title };
  for (const key of ['quote', 'state', 'session'] as const) if (text(each[key])) ticket[key] = each[key];
  return ticket;
}

/**
 * One work as read (JSON from dev-platform): only the fields above, each
 * checked; null when it isn't version 1 or has no work id. A stage it
 * doesn't know (a fifth one later) is left out; one stage told twice, the
 * first kept.
 */
export function readWorkStages(raw: unknown): WorkStages | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.v !== WORK_STAGES_VERSION || !text(value.work)) return null;
  const stages: WorkStage[] = [];
  for (const each of Array.isArray(value.stages) ? value.stages : []) {
    const stage = stageOf(each);
    if (stage && !stages.some((known) => known.stage === stage.stage)) stages.push(stage);
  }
  const tickets = (Array.isArray(value.tickets) ? value.tickets : []).map(ticketOf).filter((each): each is WorkTicket => !!each);
  const work: WorkStages = { v: WORK_STAGES_VERSION, work: value.work, tickets, stages };
  if (text(value.title)) work.title = value.title;
  const deploy = value.deploy as Record<string, unknown> | undefined;
  if (deploy && typeof deploy === 'object' && oneOf(WORK_DEPLOY_STATES, deploy.state)) {
    work.deploy = { state: deploy.state, ...(count(deploy.at) ? { at: deploy.at } : {}), ...(count(deploy.eta) ? { eta: deploy.eta } : {}) };
  }
  return work;
}

/**
 * dev-platform's file of every work (`work-stages` writes it each minute,
 * `~/.local/state/dev-platform/work-stages/works.json`): `{v:1, at, works:[…]}`,
 * the version told once for the file, not on each work. Each work read as
 * above; none when the file isn't version 1.
 */
export function readWorkStagesFile(raw: unknown): WorkStages[] {
  if (!raw || typeof raw !== 'object') return [];
  const file = raw as Record<string, unknown>;
  if (file.v !== WORK_STAGES_VERSION || !Array.isArray(file.works)) return [];
  return file.works
    .map((each) => (each && typeof each === 'object' ? readWorkStages({ ...(each as object), v: WORK_STAGES_VERSION }) : null))
    .filter((each): each is WorkStages => !!each);
}
