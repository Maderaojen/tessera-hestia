// A project's own workflow: what a repo
// says of itself in `hestia.workflow.json` at its top — whether it has a
// preview and how to build it, what runs once the person confirms a
// preview, which tests go with a turn or an area, how a branch lands, and
// the steps a ticket goes through on its way to them, each with where its
// state comes from. Hestia draws and hands on what is declared; what isn't
// declared doesn't appear. Like MCP: the project says what it can do, any
// CLI's AI reads it the same way.
//
// Pure, no imports: the backend (src/project-workflow/, the one reader)
// and the web app share it. The commands here are text handed to the AI,
// which runs them in the ticket's worktree; Hestia itself never runs them,
// but `worktree.afterRemove` (ADR 0098): no AI is there when a worktree is
// swept after its merge.
//
// Versioned: WORKFLOW_VERSION is the file's format. Fields are only added
// within a version; one this Hestia doesn't know is ignored. A file of a
// newer version is read for what is known (`newer`), never guessed at.

export const WORKFLOW_FILE = 'hestia.workflow.json';
export const WORKFLOW_VERSION = 1;
/** The most of the file that is read; past it the file counts as unreadable. */
export const WORKFLOW_FILE_MAX_BYTES = 64 * 1024;
/** The longest command or note in it. */
export const WORKFLOW_TEXT_MAX = 500;
/** The most steps a project declares. */
export const WORKFLOW_STEPS_MAX = 12;

/** The steps the app has its own words for; any other key needs its `label`. */
export const WORKFLOW_KNOWN_STEPS = ['checks', 'pr', 'merged', 'dev', 'you'] as const;

/**
 * Where a step's state comes from: the turns' reported checks and the
 * worktree's heavy jobs, the pull request's checks, git saying it is in
 * the default branch, the project's own script reporting it
 * (`hestia ledger step`), an address whose content has the commit, the
 * person's look at the ticket.
 */
export const WORKFLOW_STEP_SOURCES = ['turn-evidence', 'pr-checks', 'git-merged', 'report', 'url', 'ticket'] as const;
export type WorkflowStepSource = (typeof WORKFLOW_STEP_SOURCES)[number];

/** When a confirm's tests run: before the branch lands (the default), or on main after it merged. */
export const WORKFLOW_CONFIRM_ORDERS = ['before-land', 'after-land'] as const;
export type WorkflowConfirmOrder = (typeof WORKFLOW_CONFIRM_ORDERS)[number];

export const WORKFLOW_PREVIEW_KINDS = ['app-bundle', 'url'] as const;
export type WorkflowPreviewKind = (typeof WORKFLOW_PREVIEW_KINDS)[number];

/** A step's name for a key the app doesn't know, in each language the project gives. */
export type WorkflowLabel = { 'zh-TW'?: string; 'en-US'?: string };

export type WorkflowStep = {
  key: string;
  from: WorkflowStepSource;
  label?: WorkflowLabel;
  /** url: the address asked. */
  url?: string;
  /** A merge changing only these paths (globs) passes this step at once. */
  skipWhenOnly?: string[];
};

export type ProjectWorkflow = {
  version: number;
  /** How a ticket's preview is built; absent: no preview. */
  preview?: { kind: WorkflowPreviewKind; build: string; onLand?: boolean; when?: string };
  /**
   * What runs once the person confirms a preview (「沒問題，開始測試」); `pick`: which of them, in words.
   * `order`: before landing (absent, as before), or `after-land` — the branch lands at once and the
   * repo's own host runs them on main after the merge (2026-11-23, ADR 0097), so the AI only lands.
   */
  confirm?: { run: string; pick?: string; gate?: 'preview-seen'; order?: WorkflowConfirmOrder };
  /** What the AI runs each turn and for an area of the repo (paths: globs). */
  tests?: { turn?: string; areas?: { paths: string[]; run: string }[] };
  /** How a branch lands; absent in a file: as the repo's tools say (defaultWorkflow). */
  land?: { run: string; wait?: string };
  /**
   * A ticket worktree's own commands. `setup` (2026-12-15): what to run
   * once a worktree is opened, before anything else (e.g. install its
   * packages) — words for the AI, `ledger worktree` prints it; the backend
   * never runs it. `afterRemove` (ADR 0098): what the repo's own host runs
   * after Hestia removed one of its ticket worktrees, e.g. a script that
   * frees what the repo keeps outside its checkouts (build caches). The one
   * command here the backend runs itself — in the repo's main folder, never
   * the removed worktree's, with HESTIA_REMOVED_WORKTREE set to it.
   */
  worktree?: { setup?: string; afterRemove?: string };
  steps: WorkflowStep[];
};

/** A repo's own way to land, by where it is (the PR flow's convention): what is looked for, run and worded as such. */
export const REPO_LAND_SCRIPT = 'scripts/land.sh';

/** What a repo has without a workflow file: its own executable scripts/land.sh, the hosts' shared `land`. */
export type WorkflowRepoTools = { landScript: boolean; landCommand: boolean };

/** What is in effect for a repo: from its file, or the default (no file, or one that couldn't be read: `problems`). */
export type ResolvedWorkflow = {
  source: 'file' | 'default';
  workflow: ProjectWorkflow;
  /** Why the file wasn't used, one line each; empty when it was, or there is none. */
  problems: string[];
  /** The file is of a newer version than this Hestia's: read for what is known. */
  newer: boolean;
};

const STEP_KEY = /^[a-z][a-z0-9-]{0,31}$/;
const KNOWN: ReadonlySet<string> = new Set(WORKFLOW_KNOWN_STEPS);
const SOURCES: ReadonlySet<string> = new Set(WORKFLOW_STEP_SOURCES);
const KINDS: ReadonlySet<string> = new Set(WORKFLOW_PREVIEW_KINDS);
// Control characters (a newline among them): a command is one line of text.
const hasControl = (value: string) => [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/** The steps with no file: checks, its pull request, merged, the person's look — no 上 dev (the user, 2026-11-22: 「照建議」). */
export const DEFAULT_WORKFLOW_STEPS: readonly WorkflowStep[] = [
  { key: 'checks', from: 'turn-evidence' },
  { key: 'pr', from: 'pr-checks' },
  { key: 'merged', from: 'git-merged' },
  { key: 'you', from: 'ticket' },
];

/** How a repo lands without saying: its own scripts/land.sh first, then the shared `land`, else as its README says (none). */
export function landOfTools(tools: WorkflowRepoTools): ProjectWorkflow['land'] {
  if (tools.landScript) return { run: REPO_LAND_SCRIPT, wait: `${REPO_LAND_SCRIPT} --wait` };
  if (tools.landCommand) return { run: 'land', wait: 'land --wait' };
  return undefined;
}

/** A repo without a workflow file: lands as its tools say, no preview, nothing run on a confirm, the default steps. */
export function defaultWorkflow(tools: WorkflowRepoTools): ProjectWorkflow {
  const land = landOfTools(tools);
  return { version: WORKFLOW_VERSION, ...(land ? { land } : {}), steps: DEFAULT_WORKFLOW_STEPS.map((step) => ({ ...step })) };
}

type Parsed = { ok: true; workflow: ProjectWorkflow; newer: boolean } | { ok: false; problems: string[] };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** One line of text, at most WORKFLOW_TEXT_MAX long, not blank. */
function text(value: unknown, where: string, problems: string[]): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    problems.push(`${where}: not a text`);
    return undefined;
  }
  if (value.length > WORKFLOW_TEXT_MAX) problems.push(`${where}: longer than ${WORKFLOW_TEXT_MAX}`);
  else if (hasControl(value)) problems.push(`${where}: more than one line`);
  else return value.trim();
  return undefined;
}

function optionalText(value: unknown, where: string, problems: string[]): string | undefined {
  return value === undefined ? undefined : text(value, where, problems);
}

function texts(value: unknown, where: string, problems: string[]): string[] | undefined {
  if (!Array.isArray(value) || !value.length) {
    problems.push(`${where}: not a list of texts`);
    return undefined;
  }
  const out = value.map((one, index) => text(one, `${where}[${index}]`, problems));
  return out.every((one): one is string => one !== undefined) ? out : undefined;
}

/**
 * The address a `url` step may ask: https anywhere; http only on this
 * machine or the tailnet (localhost, 127.x, *.ts.net, 100.64.0.0/10). No
 * credentials in it.
 */
export function workflowUrlAllowed(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  const host = url.hostname;
  if (host === 'localhost' || host.endsWith('.ts.net')) return true;
  const octets = host.split('.').map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
  return octets[0] === 127 || (octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127);
}

function parseLabel(value: unknown, where: string, problems: string[]): WorkflowLabel | undefined {
  if (!isObject(value)) {
    problems.push(`${where}: not a label ({"zh-TW": …, "en-US": …})`);
    return undefined;
  }
  const label: WorkflowLabel = {};
  for (const locale of ['zh-TW', 'en-US'] as const) {
    const one = optionalText(value[locale], `${where}.${locale}`, problems);
    if (one) label[locale] = one;
  }
  if (!label['zh-TW'] && !label['en-US']) problems.push(`${where}: no zh-TW or en-US`);
  return label;
}

function parseStep(value: unknown, where: string, problems: string[]): WorkflowStep | undefined {
  if (!isObject(value)) {
    problems.push(`${where}: not a step`);
    return undefined;
  }
  const before = problems.length;
  const key = value.key;
  if (typeof key !== 'string' || !STEP_KEY.test(key)) problems.push(`${where}.key: not a step key (a-z, 0-9, -)`);
  const from = value.from;
  if (typeof from !== 'string' || !SOURCES.has(from)) problems.push(`${where}.from: not one of ${WORKFLOW_STEP_SOURCES.join(', ')}`);
  const step = { key, from } as WorkflowStep;
  if (value.label !== undefined) step.label = parseLabel(value.label, `${where}.label`, problems);
  else if (typeof key === 'string' && !KNOWN.has(key)) problems.push(`${where}.label: a step of the project's own needs its label`);
  if (from === 'url') {
    const url = text(value.url, `${where}.url`, problems);
    if (url && !workflowUrlAllowed(url)) problems.push(`${where}.url: only https, or http on this machine or the tailnet`);
    else if (url) step.url = url;
  } else if (value.url !== undefined) problems.push(`${where}.url: only for from "url"`);
  if (value.skipWhenOnly !== undefined) step.skipWhenOnly = texts(value.skipWhenOnly, `${where}.skipWhenOnly`, problems);
  return problems.length === before ? step : undefined;
}

/**
 * Reads a workflow file's JSON (already parsed): every problem with it, or
 * the workflow. Any problem and none of it is used — a half-read workflow
 * could leave out a gate the project meant (the caller falls back to the
 * default and says why). Steps left out: the default ones.
 */
export function parseWorkflow(raw: unknown): Parsed {
  const problems: string[] = [];
  if (!isObject(raw)) return { ok: false, problems: ['not a JSON object'] };
  const version = raw.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { ok: false, problems: ['version: not a whole number from 1'] };
  const workflow: ProjectWorkflow = { version, steps: [] };

  if (raw.preview !== undefined) {
    const preview = raw.preview;
    if (!isObject(preview)) problems.push('preview: not an object');
    else {
      const kind = preview.kind;
      if (typeof kind !== 'string' || !KINDS.has(kind)) problems.push(`preview.kind: not one of ${WORKFLOW_PREVIEW_KINDS.join(', ')}`);
      const build = text(preview.build, 'preview.build', problems);
      const when = optionalText(preview.when, 'preview.when', problems);
      if (preview.onLand !== undefined && typeof preview.onLand !== 'boolean') problems.push('preview.onLand: not true or false');
      if (build && typeof kind === 'string' && KINDS.has(kind)) {
        workflow.preview = { kind: kind as WorkflowPreviewKind, build, ...(preview.onLand === true ? { onLand: true } : {}), ...(when ? { when } : {}) };
      }
    }
  }

  if (raw.confirm !== undefined) {
    const confirm = raw.confirm;
    if (!isObject(confirm)) problems.push('confirm: not an object');
    else {
      const run = text(confirm.run, 'confirm.run', problems);
      const pick = optionalText(confirm.pick, 'confirm.pick', problems);
      if (confirm.gate !== undefined && confirm.gate !== 'preview-seen') problems.push('confirm.gate: only "preview-seen"');
      const order = confirm.order;
      const orderKnown = typeof order === 'string' && (WORKFLOW_CONFIRM_ORDERS as readonly string[]).includes(order);
      if (order !== undefined && !orderKnown) problems.push('confirm.order: only "before-land" or "after-land"');
      if (run) {
        workflow.confirm = {
          run, ...(pick ? { pick } : {}), ...(confirm.gate === 'preview-seen' ? { gate: 'preview-seen' as const } : {}),
          ...(orderKnown && order === 'after-land' ? { order: 'after-land' as const } : {}),
        };
      }
    }
  }

  if (raw.tests !== undefined) {
    const tests = raw.tests;
    if (!isObject(tests)) problems.push('tests: not an object');
    else {
      const turn = optionalText(tests.turn, 'tests.turn', problems);
      let areas: { paths: string[]; run: string }[] | undefined;
      if (tests.areas !== undefined) {
        if (!Array.isArray(tests.areas)) problems.push('tests.areas: not a list');
        else {
          areas = [];
          tests.areas.forEach((area, index) => {
            if (!isObject(area)) { problems.push(`tests.areas[${index}]: not an object`); return; }
            const paths = texts(area.paths, `tests.areas[${index}].paths`, problems);
            const run = text(area.run, `tests.areas[${index}].run`, problems);
            if (paths && run) areas!.push({ paths, run });
          });
        }
      }
      workflow.tests = { ...(turn ? { turn } : {}), ...(areas ? { areas } : {}) };
    }
  }

  if (raw.land !== undefined) {
    const land = raw.land;
    if (!isObject(land)) problems.push('land: not an object');
    else {
      const run = text(land.run, 'land.run', problems);
      const wait = optionalText(land.wait, 'land.wait', problems);
      if (run) workflow.land = { run, ...(wait ? { wait } : {}) };
    }
  }

  if (raw.worktree !== undefined) {
    const worktree = raw.worktree;
    if (!isObject(worktree)) problems.push('worktree: not an object');
    else {
      const setup = optionalText(worktree.setup, 'worktree.setup', problems);
      const afterRemove = optionalText(worktree.afterRemove, 'worktree.afterRemove', problems);
      if (worktree.setup === undefined && worktree.afterRemove === undefined) problems.push('worktree: neither setup nor afterRemove');
      else if (setup || afterRemove) workflow.worktree = { ...(setup ? { setup } : {}), ...(afterRemove ? { afterRemove } : {}) };
    }
  }

  if (raw.steps === undefined) workflow.steps = DEFAULT_WORKFLOW_STEPS.map((step) => ({ ...step }));
  else if (!Array.isArray(raw.steps) || !raw.steps.length) problems.push('steps: not a list of steps');
  else if (raw.steps.length > WORKFLOW_STEPS_MAX) problems.push(`steps: more than ${WORKFLOW_STEPS_MAX}`);
  else {
    const seen = new Set<string>();
    raw.steps.forEach((value, index) => {
      const step = parseStep(value, `steps[${index}]`, problems);
      if (!step) return;
      if (seen.has(step.key)) problems.push(`steps[${index}].key: "${step.key}" twice`);
      seen.add(step.key);
      workflow.steps.push(step);
    });
  }

  return problems.length ? { ok: false, problems } : { ok: true, workflow, newer: version > WORKFLOW_VERSION };
}

/**
 * What is in effect for a repo: its file's workflow (a land it doesn't
 * name: as its tools say), else the default with why the file wasn't used.
 * `file`: null when the repo has none; `{ unreadable }` when it isn't JSON
 * or is too big.
 */
export function resolveWorkflow(file: { json: unknown } | { unreadable: string } | null, tools: WorkflowRepoTools): ResolvedWorkflow {
  if (!file) return { source: 'default', workflow: defaultWorkflow(tools), problems: [], newer: false };
  if ('unreadable' in file) return { source: 'default', workflow: defaultWorkflow(tools), problems: [file.unreadable], newer: false };
  const parsed = parseWorkflow(file.json);
  if (!parsed.ok) return { source: 'default', workflow: defaultWorkflow(tools), problems: parsed.problems, newer: false };
  const land = parsed.workflow.land ?? landOfTools(tools);
  return { source: 'file', workflow: { ...parsed.workflow, ...(land ? { land } : {}) }, problems: [], newer: parsed.newer };
}

/**
 * The steps a merged ticket still goes through before the person can see
 * it (上 dev, a review the project adds…): those after `merged`, but the
 * person's own look. None (no `merged`, or nothing after it but the look):
 * merged is live (the user, 2026-11-22: no 上 dev without a workflow file).
 */
export function stepsAfterMerge(workflow: Pick<ProjectWorkflow, 'steps'>): WorkflowStep[] {
  const merged = workflow.steps.findIndex((step) => step.key === 'merged');
  if (merged < 0) return [];
  return workflow.steps.slice(merged + 1).filter((step) => step.from !== 'ticket' && step.key !== 'you');
}
