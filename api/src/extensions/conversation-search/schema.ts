import { z } from 'zod';
import type { ProcessorParse } from '../../contract/processor.js';
import { KEYWORD_CHARS, KEYWORDS_MAX, REASON_CHARS } from './prompt.js';

// What the model answers with, in the strict JSON Schema both CLIs accept
// (extensions/recap/schema.ts explains), and checked here again: the keywords,
// tidied and cut to size; the picks, only those naming a candidate the
// search gave it, one per session, each reason cut to size.

export const KEYWORDS_OUTPUT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['keywords'],
  properties: { keywords: { type: 'array', items: { type: 'string' } } },
} as const;

export const RANK_OUTPUT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['results'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'reason'],
        properties: { id: { type: 'string' }, reason: { type: 'string' } },
      },
    },
  },
} as const;

const keywordsSchema = z.object({ keywords: z.array(z.string()) }).strict();
const rankSchema = z.object({ results: z.array(z.object({ id: z.string(), reason: z.string() }).strict()) }).strict();

const cutTo = (text: string, max: number): string => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
};

export function tidyKeywords(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const keyword of raw) {
    const flat = keyword.replace(/\s+/gu, ' ').trim().normalize('NFC');
    const key = flat.toLocaleLowerCase();
    // Too long to be said word for word; a keyword is a few words.
    if (!flat || Array.from(flat).length > KEYWORD_CHARS || seen.has(key)) continue;
    seen.add(key);
    out.push(flat);
    if (out.length === KEYWORDS_MAX) break;
  }
  return out;
}

export const keywordsParse: ProcessorParse<string[]> = (raw) => {
  const parsed = keywordsSchema.safeParse(raw);
  return parsed.success ? { ok: true, value: tidyKeywords(parsed.data.keywords) } : { ok: false, reason: parsed.error.message };
};

export type RankPick = { id: string; reason: string };

/** The picks naming a candidate (`sessionOf` its session), the first of each session, at most `max`. */
export function rankParse(sessionOf: ReadonlyMap<string, string>, max: number): ProcessorParse<RankPick[]> {
  return (raw) => {
    const parsed = rankSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: parsed.error.message };
    const sessions = new Set<string>();
    const picks: RankPick[] = [];
    for (const { id, reason } of parsed.data.results) {
      const session = sessionOf.get(id);
      if (!session || sessions.has(session)) continue;
      sessions.add(session);
      picks.push({ id, reason: cutTo(reason.replace(/\s+/gu, ' ').trim(), REASON_CHARS) });
      if (picks.length === max) break;
    }
    return { ok: true, value: picks };
  };
}
