// How often and how many at once: per
// login (its token's hash), a sliding minute of requests per bucket (list;
// content and raw together; new folders), and reads under way at once — per login and
// for the whole backend. Node does file work on libuv's pool of 4 threads
// (UV_THREADPOOL_SIZE isn't set), shared with the rest of the backend, and
// a read stuck in one system call (a network disk, an iCloud file not yet
// downloaded, a protected folder's question) can't be cancelled. So the
// whole backend lets fewer host-file reads run than there are threads
// (HOST_FILES_LIMITS.concurrentTotal, 2): a slot is given back only when
// its read really ends, so stuck ones keep their slots, later reads answer
// 429 or time out, and at least two threads stay for everything else.
// GET /places takes slots too, one per place (router.ts).

export type RateBucket = 'list' | 'read' | 'folders';

export type RateLimiter = {
  /** Counts one request; null when allowed, else the seconds until one is. */
  take(login: string, bucket: RateBucket): number | null;
};

export function createRateLimiter(perMinute: Record<RateBucket, number>, now: () => number = Date.now): RateLimiter {
  const windows = new Map<string, number[]>();
  return {
    take(login, bucket) {
      const key = `${bucket}:${login}`;
      const at = now();
      const kept = (windows.get(key) ?? []).filter((time) => at - time < 60_000);
      if (kept.length >= perMinute[bucket]) {
        windows.set(key, kept);
        return Math.max(1, Math.ceil((kept[0]! + 60_000 - at) / 1000));
      }
      kept.push(at);
      windows.set(key, kept);
      // A login gone quiet doesn't stay in the map.
      if (windows.size > 1000) for (const [other, times] of windows) if (!times.some((time) => at - time < 60_000)) windows.delete(other);
      return null;
    },
  };
}

export type ConcurrencyGate = {
  /** A slot for `login` (any key: a place counts as its own), waiting at most `waitMs`; null when none came free. The returned function gives it back (once). */
  acquire(login: string): Promise<(() => void) | null>;
};

export function createConcurrencyGate(limits: { perLogin: number; total: number; waitMs: number }): ConcurrencyGate {
  const running = new Map<string, number>();
  let total = 0;
  const waiting: { login: string; grant: () => void }[] = [];
  const fits = (login: string) => total < limits.total && (running.get(login) ?? 0) < limits.perLogin;
  function take(login: string): () => void {
    total += 1;
    running.set(login, (running.get(login) ?? 0) + 1);
    let given = false;
    return () => {
      if (given) return;
      given = true;
      total -= 1;
      const left = (running.get(login) ?? 1) - 1;
      if (left) running.set(login, left);
      else running.delete(login);
      const next = waiting.findIndex((entry) => fits(entry.login));
      if (next >= 0) waiting.splice(next, 1)[0]!.grant();
    };
  }
  return {
    acquire(login) {
      if (fits(login)) return Promise.resolve(take(login));
      return new Promise((resolve) => {
        const entry = { login, grant: () => { clearTimeout(timer); resolve(take(login)); } };
        const timer = setTimeout(() => {
          const index = waiting.indexOf(entry);
          if (index >= 0) waiting.splice(index, 1);
          resolve(null);
        }, limits.waitMs);
        waiting.push(entry);
      });
    },
  };
}
