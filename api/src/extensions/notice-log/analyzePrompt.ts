import { z } from 'zod';
import type { NoticeFinding, NoticeRuleId } from '../../contract/noticeLog.js';
import type { ProcessorParse } from '../../contract/processor.js';
import { prompt, type PromptKey } from '../../i18n/index.js';
import type { ModuleLocale } from '../../module-host/types.js';
import { NOTICE_LOG_TUNING, type NoticeLogTuning } from './tuning.js';

// What the nightly analysis (analyze.ts) asks the model: the findings, each
// numbered (f1, f2 …) with its rule, facts and a few lines of evidence,
// grouped into issues by cause. The findings are untrusted (raw text from
// the CLIs and the person's sends): data between two markers that can't
// close them early. The words are in i18n/prompts/noticeLog.json (Chinese
// only). The answer is checked here: a finding it names that wasn't given,
// a notice or CLI no finding of the issue has, are left out — the model
// only sorts and explains, it never decides what is true.

/** Where a fix would go: the areas the model picks from. */
export const FIX_AREAS = ['delivery', 'screen-reading', 'cli-adapter', 'notice-display', 'notice-catalog', 'app-reporting', 'other'] as const;
export type FixArea = typeof FIX_AREAS[number];

/** The rules whose findings go to the model (the others are judged by rules alone, analyze.ts), each with what the model is told it means. */
const MODEL_RULE_WORDS = {
  'delivery.false-unconfirmed': 'noticeLog.analyze.rule.falseUnconfirmed',
  'delivery.false-cancelled': 'noticeLog.analyze.rule.falseCancelled',
  'respond.missing': 'noticeLog.analyze.rule.respondMissing',
  'notice.flicker': 'noticeLog.analyze.rule.flicker',
  'notice.disputed': 'noticeLog.analyze.rule.disputed',
} as const satisfies Partial<Record<NoticeRuleId, PromptKey>>;
export const MODEL_RULES = Object.keys(MODEL_RULE_WORDS) as (keyof typeof MODEL_RULE_WORDS)[];

/** Each area as the model is told it. */
const AREA_WORDS: Record<FixArea, PromptKey> = {
  delivery: 'noticeLog.analyze.area.delivery',
  'screen-reading': 'noticeLog.analyze.area.screenReading',
  'cli-adapter': 'noticeLog.analyze.area.cliAdapter',
  'notice-display': 'noticeLog.analyze.area.noticeDisplay',
  'notice-catalog': 'noticeLog.analyze.area.noticeCatalog',
  'app-reporting': 'noticeLog.analyze.area.appReporting',
  other: 'noticeLog.analyze.area.other',
};

const TITLE_CHARS = 60;
const CAUSE_CHARS = 600;

export const ANALYZE_OUTPUT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['issues'],
  properties: {
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'cause', 'notice', 'cli', 'area', 'findings'],
        properties: {
          title: { type: 'string' },
          cause: { type: 'string' },
          notice: { type: ['string', 'null'] },
          cli: { type: ['string', 'null'] },
          area: { type: 'string', enum: [...FIX_AREAS] },
          findings: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

const answerSchema = z.object({
  issues: z.array(z.object({
    title: z.string(), cause: z.string(), notice: z.string().nullable(), cli: z.string().nullable(),
    area: z.enum(FIX_AREAS), findings: z.array(z.string()),
  }).strict()),
}).strict();

/** An issue as the model groups it, checked: its findings by their place in the list given. */
export type ModelIssue = { title: string; cause: string; noticeId: string | null; runtimeId: string | null; area: FixArea; findings: number[] };

const cut = (text: string, max: number) => {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
};

// '<' only appears inside a JSON string, where < means the same character.
const guardMarkers = (json: string) => json.replaceAll('<<<', '\\u003c<<');

/** The ref the model names a finding by. */
export const findingRef = (index: number) => `f${index + 1}`;

export function buildAnalyzePrompt(findings: readonly NoticeFinding[], locale: ModuleLocale, tuning: NoticeLogTuning = NOTICE_LOG_TUNING): string {
  const data = findings.map((finding, index) => ({
    ref: findingRef(index), rule: finding.rule, facts: finding.facts,
    evidence: finding.evidence.slice(0, tuning.analyzeEvidenceLines).map((one) => ({ at: one.at, excerpt: cut(one.excerpt, tuning.analyzeExcerptChars) })),
  }));
  const language = locale === 'en-US' ? prompt('noticeLog.analyze.language.english') : prompt('noticeLog.analyze.language.chinese');
  return [
    prompt('noticeLog.analyze.instructions.role'),
    prompt('noticeLog.analyze.rules'),
    ...MODEL_RULES.map((rule) => `- ${prompt(MODEL_RULE_WORDS[rule])}`),
    '',
    prompt('noticeLog.analyze.instructions.group'),
    prompt('noticeLog.analyze.instructions.fields'),
    prompt('noticeLog.analyze.instructions.title'),
    prompt('noticeLog.analyze.instructions.cause'),
    prompt('noticeLog.analyze.instructions.ids'),
    prompt('noticeLog.analyze.instructions.findings'),
    prompt('noticeLog.analyze.instructions.language', { language }),
    prompt('noticeLog.analyze.areas'),
    ...FIX_AREAS.map((area) => `- ${prompt(AREA_WORDS[area])}`),
    prompt('noticeLog.analyze.instructions.noCode'),
    '',
    prompt('noticeLog.analyze.marker.start'),
    guardMarkers(JSON.stringify(data, null, 1)),
    prompt('noticeLog.analyze.marker.end'),
  ].join('\n');
}

/** A fact of the findings as a string, when it is one. */
const factsOf = (findings: readonly NoticeFinding[], name: string) => new Set(findings.flatMap((finding) => (typeof finding.facts[name] === 'string' ? [finding.facts[name] as string] : [])));

/**
 * The model's issues, checked against the findings given: each finding in
 * one issue at most (the first that names it), an issue with none left
 * out, a notice or CLI kept only when one of its findings has it.
 */
export function analyzeParse(findings: readonly NoticeFinding[]): ProcessorParse<ModelIssue[]> {
  return (raw) => {
    const parsed = answerSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: parsed.error.message };
    const taken = new Set<number>();
    const issues: ModelIssue[] = [];
    for (const issue of parsed.data.issues) {
      const own = [...new Set(issue.findings)].map((ref) => /^f(\d+)$/.exec(ref.trim())).flatMap((match) => {
        const index = match ? Number(match[1]) - 1 : -1;
        return index >= 0 && index < findings.length && !taken.has(index) ? [index] : [];
      });
      if (!own.length) continue;
      for (const index of own) taken.add(index);
      const mine = own.map((index) => findings[index]!);
      const title = cut(issue.title, TITLE_CHARS);
      if (!title) continue;
      issues.push({
        title, cause: cut(issue.cause, CAUSE_CHARS), area: issue.area, findings: own,
        noticeId: issue.notice && factsOf(mine, 'noticeId').has(issue.notice) ? issue.notice : null,
        runtimeId: issue.cli && factsOf(mine, 'runtimeId').has(issue.cli) ? issue.cli : null,
      });
    }
    return { ok: true, value: issues };
  };
}
