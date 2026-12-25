// Which conversation a ticket belongs to now, asked of the module that
// keeps the tickets (a module's `ticketSession`, types.ts) — today the
// ledger's: the session it was handed to, else the one working on it, else
// the latest it is in. Asked through ModuleHost.tickets by a module that
// only knows a ticket's id: app-previews, to push 「可以預覽了」 to that
// conversation only. None registered
// (the ledger removed): null, and the asker does without. One that can't
// answer now, with none other knowing: a failure (ticket-unanswered.ts).

import { answerRegistry } from '../answer-registry/index.js';
import { firstTicketAnswer } from './ticket-unanswered.js';

type Answer = (ticketId: string) => Promise<string | null>;
const answers = answerRegistry<Answer>();

/** Adds `answer` until the returned function is called. */
export const addTicketSessions = answers.add;

/**
 * The first non-null answer for the ticket, past one that throws; none found
 * while one threw rejects (TicketUnanswered, logged), not null (ADR 0123 E).
 */
export function ticketSessionOf(ticketId: string): Promise<string | null> {
  return firstTicketAnswer(`ticketSessionOf(${ticketId})`, answers.all().map((answer) => () => answer(ticketId)));
}
