// Which worktree a session works in, asked of whoever made it for that
// session (docs/specs/worktree-management.md 「對話在哪個工作區」) before it
// is guessed from the CLI's transcript (sync/workspace.ts). Today the
// ledger module answers for a ticket's worktree (a module's
// `sessionWorktree`, module-host/types.ts): a session working there from
// the main checkout — `cd <worktree> && …` in each command, a file written
// from the shell — leaves no trace a transcript shows. A delegation's or a
// branch line's session needs no answer: it is started inside its own
// worktree, so its CLI's folder already is it. None registered (the
// ledger module removed), or none answering: the guess, as before.

import { answerRegistry } from '../answer-registry/index.js';
import type { SessionWorktree } from '../contract/sessionWorktree.js';

/** A worktree someone made for the session: where it is, and the commit it started from — the contract's (contract/sessionWorktree.ts), the ports' type too, so what a module answers is what the core uses. */
export type OwnedWorktree = SessionWorktree;

type Answer = (sessionId: string) => Promise<OwnedWorktree | null>;
const answers = answerRegistry<Answer>();

/** Adds `answer` until the returned function is called. */
export const addWorktreeOwner = answers.add;

/** The first non-null answer for the session; one that throws counts as none. */
export async function ownedWorktree(sessionId: string): Promise<OwnedWorktree | null> {
  for (const answer of answers.all()) {
    try {
      const found = await answer(sessionId);
      if (found) return found;
    } catch {
      // Not answerable now; the next one, or the guess.
    }
  }
  return null;
}
