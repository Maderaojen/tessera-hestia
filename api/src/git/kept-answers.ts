// A table of answers kept while what they were read from is unchanged
// (stamps.ts makes the stamps), or for good (answers about commit ids
// only): how git/'s readers keep their answers (Q-T1003, Q-T1063).

// A kept answer is read again after this long anyway: a change outside the
// files stamped (the system's git config, an include) shows within it.
export const STAMPED_MAX_AGE_MS = 10 * 60_000;
const STAMPED_KEPT = 2_000;

type Kept<T> = { stamp: string; at: number; value: Promise<T> };

/**
 * A table of answers kept under a stamp (`stamped`), or for good
 * (`forGood`: about commit ids only). Concurrent asks of the same key
 * share one read; a failed read isn't kept. Bounded: the oldest key goes
 * past `kept` (STAMPED_KEPT unless given).
 */
export function keptAnswers<T>(now: () => number = Date.now, kept = STAMPED_KEPT) {
  const table = new Map<string, Kept<T>>();
  const keep = (key: string, stamp: string, read: () => Promise<T>): Promise<T> => {
    const value = read();
    table.delete(key);
    table.set(key, { stamp, at: now(), value });
    if (table.size > kept) table.delete(table.keys().next().value!);
    value.catch(() => { if (table.get(key)?.value === value) table.delete(key); });
    return value;
  };
  return {
    /** The answer kept under `key` while `stamp` (null: can't be stamped, always read) is the same; else read and kept. */
    async stamped(key: string, stamp: string | null, read: () => Promise<T>): Promise<T> {
      if (stamp === null) return read();
      const hit = table.get(key);
      if (hit && hit.stamp === stamp && now() - hit.at < STAMPED_MAX_AGE_MS) return hit.value;
      return keep(key, stamp, read);
    },
    /** The answer kept under `key` for good, once read; `keepIf` false: not kept (asked again next time). */
    async forGood(key: string, read: () => Promise<T>, keepIf: (value: T) => boolean = () => true): Promise<T> {
      const hit = table.get(key);
      if (hit) return hit.value;
      const value = keep(key, '', read);
      void value.then((answer) => { if (!keepIf(answer) && table.get(key)?.value === value) table.delete(key); }, () => undefined);
      return value;
    },
    clear(): void {
      table.clear();
    },
  };
}
