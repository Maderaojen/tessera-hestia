import { prompt } from '../../i18n/index.js';
import type { ModuleLocale } from '../../module-host/types.js';

// What the two runs of one search send the model, on stdin: the
// instructions, then the question (and the candidates) between markers.
// Both are untrusted: data inside the markers that can't close them early.
// The words are in i18n/prompts/conversationSearch.json (Chinese only).

export const KEYWORDS_MAX = 8;
export const KEYWORD_CHARS = 32;
export const REASON_CHARS = 60;

// '<' only appears inside a JSON string, where < means the same character.
const guardMarkers = (json: string) => json.replaceAll('<<<', '\\u003c<<');

const languageOf = (locale: ModuleLocale) => (locale === 'en-US' ? prompt('conversationSearch.language.english') : prompt('conversationSearch.language.chinese'));

export function buildExpandPrompt(question: string): string {
  return [
    prompt('conversationSearch.expand.role'),
    prompt('conversationSearch.expand.languages'),
    prompt('conversationSearch.expand.count', { max: KEYWORDS_MAX, chars: KEYWORD_CHARS }),
    '',
    prompt('conversationSearch.marker.questionStart'),
    guardMarkers(JSON.stringify(question)),
    prompt('conversationSearch.marker.questionEnd'),
  ].join('\n');
}

/** A candidate as the model reads it. */
export type PromptCandidate = { id: string; session: string | null; project: string; kind: 'opening' | 'match'; at: string | null; text: string };

export function buildRankPrompt(input: { question: string; candidates: readonly PromptCandidate[]; locale: ModuleLocale; max: number }): string {
  return [
    prompt('conversationSearch.rank.role'),
    prompt('conversationSearch.rank.fields'),
    prompt('conversationSearch.rank.ids'),
    prompt('conversationSearch.rank.count', { max: input.max }),
    prompt('conversationSearch.rank.reason', { language: languageOf(input.locale), chars: REASON_CHARS }),
    '',
    prompt('conversationSearch.marker.questionStart'),
    guardMarkers(JSON.stringify(input.question)),
    prompt('conversationSearch.marker.questionEnd'),
    prompt('conversationSearch.marker.candidatesStart'),
    guardMarkers(JSON.stringify(input.candidates, null, 1)),
    prompt('conversationSearch.marker.candidatesEnd'),
  ].join('\n');
}
