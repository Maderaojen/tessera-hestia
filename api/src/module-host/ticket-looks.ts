// Which tickets wait for the person to look at something a module shows
// (a module's `ticketLooks`, types.ts) — today app-previews': a preview
// built and not said 沒問題 yet. Asked
// through ModuleHost.tickets.lookFacts by the module that keeps the tickets
// (the ledger), which counts such a ticket in work as waiting on the person
// (GET /lists `waiting`, contract waitingForYou). None registered (no
// app-previews): none, and the count is as before. One that can't answer
// now: a failure (ticket-unanswered.ts), not none — the asker keeps what
// it knew.

import { answerRegistry } from '../answer-registry/index.js';
import { everyTicketAnswer } from './ticket-unanswered.js';
import type { ModuleLookFacts, ModuleTicketLook } from './types.js';

type Answer = () => Promise<readonly ModuleTicketLook[]>;
const answers = answerRegistry<Answer>();

/** Adds `answer` until the returned function is called. */
export const addTicketLooks = answers.add;

/**
 * Every answer's tickets together, each with when its look was built — the
 * latest known; null when one answer doesn't know (a look of unknown age
 * waits) — and the commits of the look kept. Rejects when one can't answer
 * now (TicketUnanswered, logged).
 */
export async function ticketLookFactsOf(): Promise<ReadonlyMap<string, ModuleLookFacts>> {
  const found = new Map<string, ModuleLookFacts>();
  for (const { id, since, commits } of await everyTicketAnswer('ticketLooks', answers.all())) {
    const facts: ModuleLookFacts = { since, ...(commits ? { commits } : {}) };
    if (!found.has(id)) { found.set(id, facts); continue; }
    const before = found.get(id)!.since;
    if (before !== null && (since === null || Date.parse(since) > Date.parse(before))) found.set(id, facts);
  }
  return found;
}

// 一個通過 (ADR 0099, 2026-12-05): the answer to that look is the ticket's own
// 通過. The module keeping the tickets says which were passed with nothing
// sent up yet (ModuleHost.tickets.passed); every module answering
// `ticketsPassed` is told — app-previews tells each one's conversation to
// send it, and says which it told (2026-12-11); the ledger tells the rest
// itself (its delivery.ts sendPassed), so a pass always sends.

type Told = (ids: readonly string[]) => Promise<readonly string[] | void>;
const told = answerRegistry<Told>();

/** Adds `listener` until the returned function is called. */
export const addTicketPasses = told.add;

/**
 * Tells every listener; one that throws is logged, the others are told all
 * the same. What it answers: the tickets any of them sent on (each once).
 */
export async function ticketsPassedTo(ids: readonly string[]): Promise<string[]> {
  const sent = new Set<string>();
  if (!ids.length) return [];
  for (const listener of told.all()) {
    try {
      for (const id of (await listener(ids)) ?? []) sent.add(id);
    } catch (error) {
      console.error('[module-host] telling a pass failed', error);
    }
  }
  return [...sent];
}
