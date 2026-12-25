import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { NOTICE_RULE_IDS, type NoticeEvidence, type NoticeFinding, type NoticeRuleId } from '../../contract/noticeLog.js';
import { PROCESSOR_CONTRACT_VERSION } from '../../contract/processor.js';
import { t, type MessageKey } from '../../i18n/index.js';
import type { CliProcessorChoice, CliProcessorOptions, ModuleLocale, ModuleSystemReport, ModuleSystemReportOutcome } from '../../module-host/types.js';
import { ANALYZE_OUTPUT_JSON_SCHEMA, analyzeParse, buildAnalyzePrompt, MODEL_RULES, type FixArea, type ModelIssue } from './analyzePrompt.js';
import { dayBefore, dayOf, type Journal } from './journal.js';
import { NOTICE_LOG_TUNING, type NoticeLogTuning } from './tuning.js';

// The nightly analysis (docs/specs/notice-log.md §6; 使用者 2026-12-14:
// 「每過一段時間後就讓 llm 自動分析是否有遺漏、有問題、錯誤通知等等，達到盡量
// 讓能力補足，但是好管理」): a day's findings, each once (rule and key),
// grouped into issues, each with a cause guessed, the notice or CLI, the
// evidence and where a fix would go —
// - findings the rules judge alone (a screen no reading knows, a notice id
//   the catalog lacks) by a template, one issue each;
// - the others by the model on the AI-assist account and model the person
//   picked (ModuleHost.processors.cli; its usage limit respected: a limited
//   account isn't run), its answer checked (analyzePrompt.ts).
// Written: the day's report (reports/<day>.json beside the findings, with
// the evidence's excerpts: raw text, on this host only), and
// for each issue a technical ticket of Hestia's own (ModuleHost.tickets
// .report: the ledger's, in the project holding Hestia), found again by the
// issue's stable key (its rule, area, notice, CLI — never the model's
// words), a note on it while it is open; at most ticketsPerDay new ones a
// day; a ticket carries no raw text (ticketText). Without a module keeping
// tickets, only the report. The model never
// changes code: it sorts and explains; what it says is checked, and the
// ticket says it is a guess.

export type IssueTicket = ModuleSystemReportOutcome;

export type NoticeIssue = {
  /** Finds the issue again, on another day too. */
  key: string;
  /** By a template (`rule`) or the model's grouping (`model`). */
  by: 'rule' | 'model';
  title: string;
  cause: string;
  noticeId: string | null;
  runtimeId: string | null;
  area: FixArea;
  /** Its findings, `rule|key` each. */
  findings: string[];
  rules: NoticeRuleId[];
  evidence: NoticeEvidence[];
  /** What its ticket came to; null: none asked (a dry run, no module keeping tickets). */
  ticket: IssueTicket | null;
};

export type ModelOutcome =
  | { status: 'done'; model: string }
  | { status: 'skipped' }
  | { status: 'no_account' }
  | { status: 'account_limited'; until: string | null }
  | { status: 'failed'; code: string };

export type NoticeReport = {
  v: 1;
  day: string;
  analyzedAt: string;
  /** The day's findings, each once. */
  findings: number;
  /** Of their rule|key, sorted: a later pass with the same is nothing new. */
  digest: string;
  model: ModelOutcome;
  /** How many passes tried this digest (a failed model run is tried again, analyzeAttempts in all). */
  attempts: number;
  issues: NoticeIssue[];
  /** Findings in no issue (the model left them out, or past analyzeFindingsMax), rule|key each. */
  unclassified: string[];
  /** New tickets this day's analysis opened, every pass of the same day together. */
  opened: number;
  dryRun?: true;
};

export type AnalyzeDeps = {
  journal: Journal;
  /** The CLI processor on the AI-assist account and model (ModuleHost.processors.cli). */
  processor: (options: CliProcessorOptions) => Promise<CliProcessorChoice>;
  /** A ticket of Hestia's own (ModuleHost.tickets.report); absent or null answer: no module keeps tickets. */
  report?: (report: ModuleSystemReport) => Promise<ModuleSystemReportOutcome | null>;
  locale: () => ModuleLocale;
  /** The `hestia` command's name, for the ticket's pointer to the report. */
  command: string;
  /** Where the model's runs get a folder each. */
  runnerRoot: string;
  now?: () => Date;
  tuning?: NoticeLogTuning;
  log?: (message: string, error?: unknown) => void;
};

export type AnalyzeResult =
  | { status: 'empty'; day: string }
  | { status: 'unchanged'; report: NoticeReport }
  | { status: 'analyzed'; report: NoticeReport };

/** Each area as the person reads it. */
export const AREA_NAMES: Record<FixArea, MessageKey> = {
  delivery: 'noticeLog.area.delivery',
  'screen-reading': 'noticeLog.area.screenReading',
  'cli-adapter': 'noticeLog.area.cliAdapter',
  'notice-display': 'noticeLog.area.noticeDisplay',
  'notice-catalog': 'noticeLog.area.noticeCatalog',
  'app-reporting': 'noticeLog.area.appReporting',
  other: 'noticeLog.area.other',
};

const TICKET_LINES: Record<IssueTicket['action'], MessageKey> = {
  opened: 'noticeLog.report.issueTicket.opened',
  noted: 'noticeLog.report.issueTicket.noted',
  kept: 'noticeLog.report.issueTicket.kept',
  none: 'noticeLog.report.issueTicket.none',
};

/** The rules judged by a template alone; the rest go to the model (MODEL_RULES). */
const RULE_ONLY: readonly NoticeRuleId[] = ['screen.unrecognized', 'notice.unknown-id'];

const findingId = (finding: NoticeFinding) => `${finding.rule}|${finding.key}`;
const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** A day's findings, each once (rule and key: the first found), in the order found. */
export function distinctFindings(findings: readonly NoticeFinding[]): NoticeFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const id = findingId(finding);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** An issue by a template, for a finding the rules judge alone. */
function ruleIssue(finding: NoticeFinding): Omit<NoticeIssue, 'ticket'> {
  const facts = finding.facts;
  const base = { by: 'rule' as const, findings: [findingId(finding)], rules: [finding.rule], evidence: finding.evidence };
  if (finding.rule === 'screen.unrecognized') {
    const cli = str(facts.runtimeId) ?? t('noticeLog.ticket.none');
    return {
      ...base, key: `screen.unrecognized|${finding.key}`, area: 'screen-reading', noticeId: null, runtimeId: str(facts.runtimeId),
      title: t('noticeLog.issue.screen.title', { cli }),
      cause: t('noticeLog.issue.screen.cause', { cli, readAs: str(facts.readAs) ?? '?', seen: facts.seen ?? 1, sessions: facts.sessions ?? 1 }),
    };
  }
  const noticeId = str(facts.noticeId) ?? finding.key;
  return {
    ...base, key: `notice.unknown-id|${noticeId}`, area: 'notice-catalog', noticeId, runtimeId: null,
    title: t('noticeLog.issue.unknownId.title', { noticeId }),
    cause: t('noticeLog.issue.unknownId.cause', { noticeId }),
  };
}

/** The rule most of the findings have (the first of NOTICE_RULE_IDS on a tie). */
function mainRule(rules: readonly NoticeRuleId[]): NoticeRuleId {
  const counts = new Map<NoticeRuleId, number>();
  for (const rule of rules) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  return [...NOTICE_RULE_IDS].filter((rule) => counts.has(rule)).sort((a, b) => counts.get(b)! - counts.get(a)!)[0]!;
}

/** What the model's issues come to: each keyed by what it is about (never its words), two of one key as one. */
function modelIssues(groups: readonly ModelIssue[], given: readonly NoticeFinding[], tuning: NoticeLogTuning): Omit<NoticeIssue, 'ticket'>[] {
  const byKey = new Map<string, Omit<NoticeIssue, 'ticket'>>();
  for (const group of groups) {
    const mine = group.findings.map((index) => given[index]!);
    const rules = mine.map((finding) => finding.rule);
    const key = `${mainRule(rules)}|${group.area}|${group.noticeId ?? '-'}|${group.runtimeId ?? '-'}`;
    const prior = byKey.get(key);
    if (prior) {
      prior.findings.push(...mine.map(findingId));
      prior.rules.push(...rules);
      continue;
    }
    byKey.set(key, {
      key, by: 'model', title: group.title, cause: group.cause, noticeId: group.noticeId, runtimeId: group.runtimeId, area: group.area,
      findings: mine.map(findingId), rules,
      evidence: mine.flatMap((finding) => finding.evidence.slice(0, 1)).slice(0, tuning.ticketEvidenceLines),
    });
  }
  return [...byKey.values()].map((issue) => ({ ...issue, rules: [...new Set(issue.rules)] }));
}

/** The model's grouping of `findings`, or why there is none. */
async function askModel(deps: AnalyzeDeps, findings: readonly NoticeFinding[], tuning: NoticeLogTuning): Promise<{ outcome: ModelOutcome; issues: Omit<NoticeIssue, 'ticket'>[] }> {
  if (!findings.length) return { outcome: { status: 'skipped' }, issues: [] };
  const runnerDir = path.join(deps.runnerRoot, randomUUID());
  try {
    const choice = await deps.processor({ runnerDir, timeoutMs: tuning.analyzeTimeoutMs, logTag: 'notice-log', tmpPrefix: 'hestia-notice-' });
    if ('unavailable' in choice) return { outcome: { status: 'no_account' }, issues: [] };
    // The person's usage limit: a limited account isn't run (its runs are theirs first).
    const availability = await choice.processor.availability();
    if (availability.available && availability.limited) return { outcome: { status: 'account_limited', until: availability.limited.until }, issues: [] };
    const parse = analyzeParse(findings);
    const outcome = await choice.processor.run({
      contractVersion: PROCESSOR_CONTRACT_VERSION, jobId: randomUUID(), task: { kind: 'notice-log-analysis', outputVersion: 1 },
      prompt: buildAnalyzePrompt(findings, deps.locale(), tuning), outputSchema: ANALYZE_OUTPUT_JSON_SCHEMA, timeoutMs: tuning.analyzeTimeoutMs,
    }, { parse });
    if (outcome.status === 'done') return { outcome: { status: 'done', model: choice.model }, issues: modelIssues(outcome.output, findings, tuning) };
    if (outcome.status === 'failed' && outcome.code === 'account_limited') return { outcome: { status: 'account_limited', until: outcome.until ?? null }, issues: [] };
    return { outcome: { status: 'failed', code: outcome.status === 'failed' ? outcome.code : 'run_failed' }, issues: [] };
  } finally {
    await rm(runnerDir, { recursive: true, force: true }).catch(() => {});
  }
}

// 使用者 2026-12-14: raw text — what was sent, the CLI's screen — stays on
// this host and goes after 14 days; a ticket outlives that, so it carries
// none: no excerpt, only where the evidence is (its log lines, the
// findings' keys) and the command that shows the report on the host. The
// model's own words (an issue's title and cause) go in only when they quote
// none of it: no RAW_RUN characters in a row of a raw text of its findings.

/** How many characters in a row of a raw text make a quote of it. */
const RAW_RUN = 12;

/** The raw texts in a finding's evidence: a screen sample (an excerpt that isn't a line of JSON) and the sent text, sample and input box in one. */
export function rawTexts(findings: readonly NoticeFinding[]): string[] {
  const raw: string[] = [];
  for (const one of findings.flatMap((finding) => finding.evidence)) {
    if (!one.excerpt.startsWith('{')) { raw.push(one.excerpt); continue; }
    // An excerpt may be cut short (…): the fields read as far as they go.
    for (const match of one.excerpt.matchAll(/"(?:text|sample|box)":"((?:\\.|[^"\\])*)/g)) {
      try { raw.push(JSON.parse(`"${match[1]!.replace(/\\$/, '')}"`) as string); } catch { raw.push(match[1]!); }
    }
  }
  return raw.filter((text) => text.length >= RAW_RUN);
}

/** Whether `text` has RAW_RUN characters in a row of one of `raw`. */
export function quotesRaw(text: string, raw: readonly string[]): boolean {
  if (text.length < RAW_RUN) return false;
  for (let at = 0; at + RAW_RUN <= text.length; at += 1) {
    const part = text.slice(at, at + RAW_RUN);
    if (raw.some((one) => one.includes(part))) return true;
  }
  return false;
}

/** The ticket's title: the issue's, or (quoting raw text) its area and rule. */
export function ticketTitle(issue: Omit<NoticeIssue, 'ticket'>, raw: readonly string[]): string {
  const title = quotesRaw(issue.title, raw) ? t('noticeLog.issue.plainTitle', { area: t(AREA_NAMES[issue.area]), rule: issue.rules[0] ?? '' }) : issue.title;
  return t('noticeLog.ticket.title', { title });
}

/** The ticket's words: the day, the cause (unless it quotes raw text), where, where the evidence is, the model's guess said as one, where the report is. */
export function ticketText(issue: Omit<NoticeIssue, 'ticket'>, day: string, model: ModelOutcome, command: string, raw: readonly string[]): string {
  const none = t('noticeLog.ticket.none');
  const refs = [...new Set(issue.evidence.map((one) => one.ref))];
  return [
    t('noticeLog.ticket.day', { day, count: issue.findings.length, rules: issue.rules.join(', ') }),
    quotesRaw(issue.cause, raw) ? t('noticeLog.ticket.causeInReport') : t('noticeLog.ticket.cause', { cause: issue.cause }),
    t('noticeLog.ticket.where', { notice: issue.noticeId ?? none, cli: issue.runtimeId ?? none, area: t(AREA_NAMES[issue.area]) }),
    t('noticeLog.ticket.evidence'),
    ...refs.map((ref) => `- ${ref}`),
    t('noticeLog.ticket.findings', { findings: issue.findings.join(t('noticeLog.ticket.join')) }),
    ...(issue.by === 'model' && model.status === 'done' ? [t('noticeLog.ticket.byModel', { model: model.model })] : []),
    t('noticeLog.ticket.more', { command, day }),
  ].join('\n');
}

/** A report as written before (or not one: null). */
function readReport(value: unknown): NoticeReport | null {
  return value && typeof value === 'object' && (value as { v?: unknown }).v === 1 && Array.isArray((value as NoticeReport).issues) ? value as NoticeReport : null;
}

// One analysis at a time per journal (the schedule's and the command's): the second waits for the first.
const running = new WeakMap<Journal, Promise<unknown>>();

/**
 * Analyzes `day` (see the top). `force` (the command): even when its
 * findings are what the last report had; `dryRun`: writes nothing and asks
 * for no ticket, the report only returned.
 */
export function analyzeDay(deps: AnalyzeDeps, day: string, options: { force?: boolean; dryRun?: boolean } = {}): Promise<AnalyzeResult> {
  const before = running.get(deps.journal) ?? Promise.resolve();
  const run = before.catch(() => {}).then(() => analyzeOnce(deps, day, options));
  running.set(deps.journal, run);
  return run;
}

async function analyzeOnce(deps: AnalyzeDeps, day: string, options: { force?: boolean; dryRun?: boolean }): Promise<AnalyzeResult> {
  const tuning = deps.tuning ?? NOTICE_LOG_TUNING;
  const log = deps.log ?? console.error;
  const findings = distinctFindings(await deps.journal.findings(day));
  if (!findings.length) return { status: 'empty', day };
  const digest = hash(findings.map(findingId).sort().join('\n'));
  const before = readReport(await deps.journal.report(day));
  const sameFindings = before?.digest === digest && !before.dryRun;
  const retry = sameFindings && (before.model.status === 'failed' || before.model.status === 'account_limited') && before.attempts < tuning.analyzeAttempts;
  if (sameFindings && !retry && !options.force) return { status: 'unchanged', report: before };

  const ruleOnly = findings.filter((finding) => RULE_ONLY.includes(finding.rule));
  // The model's share: the first analyzeFindingsMax, in the order found; the rest stay unclassified.
  const forModel = findings.filter((finding) => (MODEL_RULES as readonly NoticeRuleId[]).includes(finding.rule)).slice(0, tuning.analyzeFindingsMax);
  const { outcome, issues: grouped } = await askModel(deps, forModel, tuning);
  const issues: Omit<NoticeIssue, 'ticket'>[] = [...ruleOnly.map(ruleIssue), ...grouped].sort((a, b) => b.findings.length - a.findings.length);
  const inIssues = new Set(issues.flatMap((issue) => issue.findings));

  let opened = before && !before.dryRun ? before.opened : 0;
  const ticketed: NoticeIssue[] = [];
  const byId = new Map(findings.map((finding) => [findingId(finding), finding]));
  for (const issue of issues) {
    let ticket: IssueTicket | null = null;
    if (!options.dryRun && deps.report) {
      const raw = rawTexts(issue.findings.flatMap((id) => byId.get(id) ?? []));
      try {
        ticket = await deps.report({
          module: 'notice-log', key: issue.key, mayOpen: opened < tuning.ticketsPerDay,
          title: ticketTitle(issue, raw), criterion: t('noticeLog.ticket.criterion'),
          text: ticketText(issue, day, outcome, deps.command, raw),
        });
        if (ticket?.action === 'opened') opened += 1;
      } catch (error) {
        log(`[notice-log] notice_log_ticket_failed ${issue.key}`, error);
      }
    }
    ticketed.push({ ...issue, ticket });
  }
  const report: NoticeReport = {
    v: 1, day, analyzedAt: (deps.now ?? (() => new Date()))().toISOString(), findings: findings.length, digest, model: outcome,
    attempts: sameFindings ? before.attempts + 1 : 1, issues: ticketed,
    unclassified: findings.map(findingId).filter((id) => !inIssues.has(id)), opened,
    ...(options.dryRun ? { dryRun: true as const } : {}),
  };
  if (!options.dryRun) await deps.journal.writeReport(day, report);
  return { status: 'analyzed', report };
}

/** On the schedule: yesterday's findings, once it is past analyzeHour (a pass before, or with nothing new: nothing). */
export async function analyzeWhenDue(deps: AnalyzeDeps): Promise<AnalyzeResult | null> {
  const tuning = deps.tuning ?? NOTICE_LOG_TUNING;
  const now = (deps.now ?? (() => new Date()))();
  if (now.getHours() < tuning.analyzeHour) return null;
  return analyzeDay(deps, dayBefore(dayOf(now)));
}

/** A report as the command prints it. */
export function reportText(report: NoticeReport): string {
  const model = report.model;
  const llm = model.status === 'done' ? t('noticeLog.llm.done', { model: model.model })
    : model.status === 'account_limited' ? t('noticeLog.llm.accountLimited', { until: model.until ? t('noticeLog.llm.until', { until: model.until }) : '' })
      : model.status === 'failed' ? t('noticeLog.llm.failed', { code: model.code })
        : model.status === 'no_account' ? t('noticeLog.llm.noAccount') : t('noticeLog.llm.skipped');
  const lines = [t('noticeLog.report.head', { day: report.day, findings: report.findings, issues: report.issues.length, opened: report.opened, llm })];
  if (report.dryRun) lines.push(t('noticeLog.report.dryRun'));
  report.issues.forEach((issue, index) => {
    lines.push('', t('noticeLog.report.issue', { n: index + 1, title: issue.title, count: issue.findings.length, area: t(AREA_NAMES[issue.area]) }));
    lines.push(t('noticeLog.report.issueCause', { cause: issue.cause }));
    for (const one of issue.evidence) lines.push(`   - ${one.ref} ${one.excerpt}`);
    if (issue.ticket) lines.push(t(TICKET_LINES[issue.ticket.action], { item: issue.ticket.item }));
  });
  if (report.unclassified.length) lines.push('', t('noticeLog.report.unclassified', { count: report.unclassified.length }));
  return `${lines.join('\n')}\n`;
}

/** A day's report as written, or null. */
export async function readDayReport(journal: Journal, day: string): Promise<NoticeReport | null> {
  return readReport(await journal.report(day));
}
