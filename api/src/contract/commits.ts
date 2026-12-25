// A commit's id as Hestia is given it: git's own, or a short one a person,
// an LLM or a tool wrote. Pure.

/** The fewest characters a short id may have to name a commit. */
const SHORTEST_ID = 7;
/** A commit's id as given, short or whole (SHA-1's 40 characters or SHA-256's 64). */
export const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;
/** A whole one, as git says it: what it names never changes, so an answer about it can be kept. */
export const FULL_COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/** Whether two ids name one commit: the same, or one the start (7 characters or more) of the other, in either case. */
export function sameCommit(a: string, b: string): boolean {
  if (a.length < SHORTEST_ID || b.length < SHORTEST_ID) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long.toLowerCase().startsWith(short.toLowerCase());
}
