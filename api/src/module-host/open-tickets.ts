// The tickets not finished yet, each with the conversation it belongs to
// (a module's `openTickets`, types.ts) — today the ledger's. Asked through
// ModuleHost.tickets.open by host-status, to say what each open session
// still has (docs/specs/host-status.md §6a, Q-T1410). None registered (the
// ledger removed): none. One that can't answer now: a failure
// (ticket-unanswered.ts), not none — a session would read as finished.

import { answerRegistry } from '../answer-registry/index.js';
import { everyTicketAnswer } from './ticket-unanswered.js';
import type { ModuleOpenTicket } from './types.js';

type Answer = () => Promise<readonly ModuleOpenTicket[]>;
const answers = answerRegistry<Answer>();

/** Adds `answer` until the returned function is called. */
export const addOpenTickets = answers.add;

/** Every answer's tickets together; rejects when one of them can't answer now (TicketUnanswered, logged). */
export function openTicketsOf(): Promise<ModuleOpenTicket[]> {
  return everyTicketAnswer('openTickets', answers.all());
}
