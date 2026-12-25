// Which project a ticket belongs to, asked of the module that keeps the
// tickets (a module's `ticketProject`, types.ts) — today the ledger's
// (its list id is the project's id). Asked through ModuleHost.tickets by a
// module that only knows a ticket's id: app-previews, to group 預覽版本
// by project. None registered (the
// ledger removed): null, and the asker does without. One that can't answer
// now, with none other knowing: a failure (ticket-unanswered.ts).

import { answerRegistry } from '../answer-registry/index.js';
import { firstTicketAnswer } from './ticket-unanswered.js';

type Answer = (ticketId: string) => Promise<string | null>;
const answers = answerRegistry<Answer>();

/** Adds `answer` until the returned function is called. */
export const addTicketProjects = answers.add;

/**
 * The first non-null answer for the ticket, past one that throws; none found
 * while one threw rejects (TicketUnanswered, logged), not null (ADR 0123 E).
 */
export function ticketProjectOf(ticketId: string): Promise<string | null> {
  return firstTicketAnswer(`ticketProjectOf(${ticketId})`, answers.all().map((answer) => () => answer(ticketId)));
}
