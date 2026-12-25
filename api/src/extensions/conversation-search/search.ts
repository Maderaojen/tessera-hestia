import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { CONVERSATION_SEARCH_MAX_RESULTS, type ConversationSearchResponse, type ConversationSearchResult } from '../../contract/conversationSearch.js';
import { PROCESSOR_CONTRACT_VERSION, type JsonSchemaObject, type ProcessorParse } from '../../contract/processor.js';
import type { CliProcessorChoice, CliProcessorOptions, ModuleHost, ModuleLocale, ModuleSession, ModuleTurnPlace } from '../../module-host/types.js';
import { buildExpandPrompt, buildRankPrompt, type PromptCandidate } from './prompt.js';
import { KEYWORDS_OUTPUT_JSON_SCHEMA, keywordsParse, RANK_OUTPUT_JSON_SCHEMA, rankParse, tidyKeywords } from './schema.js';

// One AI search:
// 1. the model turns the question into keywords (both languages, synonyms);
// 2. the host's own keyword search finds where they are said, the
//    sessions hit by the most keywords first, a few places each; with them
//    go how each of those sessions' conversations start, and how the most
//    recent other sessions' do — at most CANDIDATES_MAX in all;
// 3. the model picks the ones that fit, best first, with a reason each.
// The model only names candidates; where a result opens is the host's own
// place for it. Recaps are never read. Given up on (both runs stop) when
// the one asking goes away.

export const CANDIDATES_MAX = 60;
const MATCHES_MAX = 40;
const MATCHES_PER_KEYWORD = 30;
const MATCHES_PER_SESSION = 3;
const OPENINGS_PER_SESSION = 2;
const OTHER_SESSIONS = 20;
const TEXT_CHARS = 240;
export const EXPAND_TIMEOUT_MS = 45_000;
export const RANK_TIMEOUT_MS = 90_000;
// The question itself is searched for too, when it is short enough to be said as it is.
const QUESTION_AS_KEYWORD_CHARS = 32;

export type SearchPorts = {
  sessions: ModuleHost['sessions'];
  processor(options: CliProcessorOptions): Promise<CliProcessorChoice>;
  locale(): ModuleLocale;
  // Each search gets an empty folder of its own under it.
  runnerRoot: string;
};

export type SearchOutcome =
  | { ok: true; response: ConversationSearchResponse }
  | { ok: false; code: 'assist_no_account' | 'cancelled' }
  | { ok: false; code: 'assist_failed'; reason: string };

type Candidate = ModuleTurnPlace & { id: string; sessionId: string; kind: 'opening' | 'match'; at: string | null; text: string };

const cut = (text: string, max: number): string => {
  const chars = Array.from(text.replace(/\s+/gu, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};
const placeKey = (sessionId: string, place: ModuleTurnPlace) => [sessionId, place.conversationId, place.turnIndex, place.part, place.followUpIndex ?? ''].join(':');

/** The candidates for these keywords: the matches, then how the sessions start. */
export async function gatherCandidates(sessions: ModuleHost['sessions'], keywords: readonly string[], sessionId?: string): Promise<Candidate[]> {
  // Each session's matches in the order found, and how many keywords hit it.
  const bySession = new Map<string, { hits: Candidate[]; keywords: number }>();
  const seen = new Set<string>();
  for (const keyword of keywords) {
    const hits = await sessions.findText(keyword, { limit: MATCHES_PER_KEYWORD, perSession: MATCHES_PER_SESSION, ...(sessionId ? { sessionId } : {}) });
    const hitSessions = new Set<string>();
    for (const hit of hits) {
      const entry = bySession.get(hit.sessionId) ?? { hits: [], keywords: 0 };
      bySession.set(hit.sessionId, entry);
      if (!hitSessions.has(hit.sessionId)) { hitSessions.add(hit.sessionId); entry.keywords += 1; }
      const key = placeKey(hit.sessionId, hit);
      if (seen.has(key)) continue;
      seen.add(key);
      entry.hits.push({ id: '', sessionId: hit.sessionId, conversationId: hit.conversationId, turnIndex: hit.turnIndex, part: hit.part, followUpIndex: hit.followUpIndex, kind: 'match', at: hit.at, text: hit.snippet });
    }
  }
  const ranked = [...bySession.entries()].sort((a, b) => b[1].keywords - a[1].keywords);
  const out: Candidate[] = [];
  for (const [, entry] of ranked) {
    for (const hit of entry.hits.slice(0, MATCHES_PER_SESSION)) {
      if (out.length >= MATCHES_MAX) break;
      out.push(hit);
    }
  }
  // How the matched sessions start, then the most recent others (list() is in no order).
  const listed = sessionId ? [await sessions.get(sessionId)].filter((s): s is ModuleSession => !!s) : await sessions.list();
  const recent = [...listed].sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0));
  const matched = ranked.map(([id]) => id);
  const others = recent.map((session) => session.id).filter((id) => !bySession.has(id)).slice(0, OTHER_SESSIONS);
  for (const id of [...matched, ...others]) {
    if (out.length >= CANDIDATES_MAX) break;
    const openings = await sessions.openings(id);
    // The first conversation's start, and the latest one's (where it is now).
    const picked = openings.length > OPENINGS_PER_SESSION ? [openings[0]!, openings.at(-1)!] : openings;
    for (const opening of picked) {
      const key = placeKey(id, opening);
      if (seen.has(key) || out.length >= CANDIDATES_MAX) continue;
      seen.add(key);
      out.push({ id: '', sessionId: id, conversationId: opening.conversationId, turnIndex: opening.turnIndex, part: opening.part, followUpIndex: opening.followUpIndex, kind: 'opening', at: opening.at, text: cut(opening.text, TEXT_CHARS) });
    }
  }
  return out.map((candidate, index) => ({ ...candidate, id: `c${index + 1}` }));
}

export function createConversationSearch(ports: SearchPorts) {
  async function search(question: string, options: { sessionId?: string; signal?: AbortSignal } = {}): Promise<SearchOutcome> {
    const { signal, sessionId } = options;
    const runnerDir = path.join(ports.runnerRoot, randomUUID());
    try {
      const choice = await ports.processor({ runnerDir, timeoutMs: RANK_TIMEOUT_MS, logTag: 'conversation-search', tmpPrefix: 'hestia-search-' });
      if ('unavailable' in choice) return { ok: false, code: 'assist_no_account' };
      const run = async <T>(kind: string, prompt: string, outputSchema: JsonSchemaObject, parse: ProcessorParse<T>, timeoutMs: number) => {
        const outcome = await choice.processor.run({ contractVersion: PROCESSOR_CONTRACT_VERSION, jobId: randomUUID(), task: { kind, outputVersion: 1 }, prompt, outputSchema, timeoutMs }, { parse, signal });
        if (signal?.aborted) return { ok: false as const, code: 'cancelled' as const };
        if (outcome.status === 'done') return { ok: true as const, value: outcome.output };
        return { ok: false as const, code: 'assist_failed' as const, reason: outcome.status === 'failed' ? outcome.code : 'run_failed' };
      };

      const expanded = await run('conversation-search-keywords', buildExpandPrompt(question), KEYWORDS_OUTPUT_JSON_SCHEMA, keywordsParse, EXPAND_TIMEOUT_MS);
      if (!expanded.ok) return expanded;
      const own = Array.from(question.trim()).length <= QUESTION_AS_KEYWORD_CHARS ? [question] : [];
      const keywords = tidyKeywords([...own, ...expanded.value]);
      const candidates = await gatherCandidates(ports.sessions, keywords, sessionId);
      if (signal?.aborted) return { ok: false, code: 'cancelled' };
      if (!candidates.length) return { ok: true, response: { results: [], keywords } };

      const sessions = new Map<string, ModuleSession | null>();
      for (const candidate of candidates) if (!sessions.has(candidate.sessionId)) sessions.set(candidate.sessionId, await ports.sessions.get(candidate.sessionId));
      const promptCandidates: PromptCandidate[] = candidates.map((candidate) => {
        const session = sessions.get(candidate.sessionId);
        return { id: candidate.id, session: session?.alias ?? session?.autoTitle ?? null, project: session?.projectName ?? '', kind: candidate.kind, at: candidate.at, text: candidate.text };
      });
      const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
      const ranked = await run(
        'conversation-search-rank',
        buildRankPrompt({ question, candidates: promptCandidates, locale: ports.locale(), max: CONVERSATION_SEARCH_MAX_RESULTS }),
        RANK_OUTPUT_JSON_SCHEMA,
        rankParse(new Map(candidates.map((candidate) => [candidate.id, candidate.sessionId])), CONVERSATION_SEARCH_MAX_RESULTS),
        RANK_TIMEOUT_MS,
      );
      if (!ranked.ok) return ranked;
      const results: ConversationSearchResult[] = ranked.value.map(({ id, reason }) => {
        const found = byId.get(id)!;
        return { sessionId: found.sessionId, conversationId: found.conversationId, turnIndex: found.turnIndex, part: found.part, followUpIndex: found.followUpIndex, at: found.at, snippet: found.text, reason };
      });
      return { ok: true, response: { results, keywords } };
    } finally {
      await rm(runnerDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return { search };
}
export type ConversationSearch = ReturnType<typeof createConversationSearch>;
