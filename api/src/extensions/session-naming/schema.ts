import { z } from 'zod';
import type { ProcessorParse } from '../../contract/processor.js';
import { SESSION_NAME_MAX_CHARS } from '../../contract/sessionNaming.js';

// What the model answers with: a list of names. Strict JSON Schema for both
// CLIs (as extensions/recap/schema.ts explains); every answer is checked here again,
// and each name tidied: trimmed, quotes and a final full stop taken off,
// cut to SESSION_NAME_MAX_CHARS, the same one once, never just the
// project's name.

export const NAMING_OUTPUT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['titles'],
  properties: { titles: { type: 'array', items: { type: 'string' } } },
} as const;

const outputSchema = z.object({ titles: z.array(z.string()) }).strict();

// Quotes (ASCII, curly, and the CJK corner and angle brackets) and a final
// full stop or mark (ASCII and full-width), written as escapes.
const QUOTES = /^["'\u300c\u300e\u201c\u2018\u300a\u3010\s]+|["'\u300d\u300f\u201d\u2019\u300b\u3011\s]+$/gu;
const END = /[\u3002.!\uff01?\uff1f]+$/u;

export function tidyTitle(raw: string): string {
  let flat = raw.replace(/\s+/gu, ' ').trim();
  // Quotes and a full stop in either order: 「…」。 as well as "….".
  for (let before = ''; before !== flat;) {
    before = flat;
    flat = flat.replace(QUOTES, '').replace(END, '').trim();
  }
  const chars = Array.from(flat);
  return chars.length > SESSION_NAME_MAX_CHARS ? `${chars.slice(0, SESSION_NAME_MAX_CHARS - 1).join('')}…` : flat;
}

export function tidyTitles(raw: readonly string[], projectName: string, count: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const title of raw.map(tidyTitle)) {
    const key = title.toLocaleLowerCase();
    if (!title || seen.has(key) || key === projectName.trim().toLocaleLowerCase()) continue;
    seen.add(key);
    out.push(title);
    if (out.length === count) break;
  }
  return out;
}

/** The answer's names, or a misfit (an answer with no usable name is one). */
export function namingParse(projectName: string, count: number): ProcessorParse<string[]> {
  return (raw) => {
    const parsed = outputSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: parsed.error.message };
    const titles = tidyTitles(parsed.data.titles, projectName, count);
    return titles.length ? { ok: true, value: titles } : { ok: false, reason: 'no usable name' };
  };
}
