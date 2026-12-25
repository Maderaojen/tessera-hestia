// The six states a person is shown of a ticket, and the words of one that
// waits for them, for the modules that read tickets through the host
// (ModuleHost.tickets.about: `stage`, `state`) as well as for their keeper,
// the ledger (its contract gives these on). One list: a module that reads a
// ticket's state never writes the names again. Imports nothing.

/**
 * The six states a person is shown (ADR 0064 §14): 等你開工, 在做, 做了等你看,
 * 通過 (LLM 結案 for a technical ticket the LLM closed), 退回, 不做了. They
 * don't grow: anything finer (waiting on, blocked, a question) is a small
 * line inside a ticket.
 */
export const TICKET_STAGES = ['adopt', 'doing', 'review', 'passed', 'returned', 'dropped'] as const;
export type TicketStage = (typeof TICKET_STAGES)[number];

export const isTicketStage = (value: unknown): value is TicketStage => (TICKET_STAGES as readonly unknown[]).includes(value);

/** Ended as its stage says it: passed (by you, or closed by the LLM) or dropped — nothing more to do on it. */
export function isEndedStage(stage: TicketStage): boolean {
  return stage === 'passed' || stage === 'dropped';
}

/** The keeper's words for a ticket with something for the user to answer or decide, besides one to look at (stage `review`). */
export const ASKING_PHASES = ['asking', 'stuck', 'flagged', 'suggests'] as const;
export type AskingPhase = (typeof ASKING_PHASES)[number];
