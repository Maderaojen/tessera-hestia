// The folders of tickets' worktrees taken away for now to free a place
// while their preview waits for the person (ADR 0107 「讓出位置」; a
// module's `parkedWorktrees`, types.ts — today the ledger's). Asked
// through ModuleHost.tickets.parkedWorktrees by app-previews, which keeps
// a preview built in one instead of taking its work for done with. None
// registered (the ledger removed): none. One that can't answer now makes
// the whole answer fail (ADR 0123 E): the asker keeps what it would have
// deleted rather than take a failure for none.

import { answerRegistry } from '../answer-registry/index.js';
import { everyTicketAnswer } from './ticket-unanswered.js';

type Answer = () => Promise<readonly string[]>;
const answers = answerRegistry<Answer>();

/** Adds `answer` until the returned function is called. */
export const addParkedWorktrees = answers.add;

/** Every answer's folders together; rejects when one of them can't answer now (TicketUnanswered, logged; not taken as none). */
export async function parkedWorktreesOf(): Promise<ReadonlySet<string>> {
  return new Set(await everyTicketAnswer('parkedWorktrees', answers.all()));
}
