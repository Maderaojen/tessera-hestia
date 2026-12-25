// What stands before GET /api/push/notices/:id read with a notice key
// (routes/push.ts), the one push route in front of the login: a few
// requests a minute from each source, and a log line counting the keys
// refused, so someone trying keys shows up in the backend's log. A key
// is 256 random bits, so the limit is about load and noise, not guessing.
// Memory only: a restart starts the counts again. Never logs the key.

/** Requests one source may make in a window; a phone fetches once per notification. */
export const NOTICE_KEY_REQUESTS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;
// Sources remembered at most; past it the oldest window goes first.
const MAX_SOURCES = 1000;

export type NoticeKeyGuard = {
  /** Counts a request from `source`: 0 when it may go on, otherwise the seconds to wait. */
  take(source: string): number;
  /** A key refused (push_notice_key_invalid, or push_action_key_invalid) from `source`: logged with the running count. */
  refused(source: string, code?: string): void;
};

export function noticeKeyGuard(options: { perMinute?: number; now?: () => number; log?: (line: string) => void } = {}): NoticeKeyGuard {
  const perMinute = options.perMinute ?? NOTICE_KEY_REQUESTS_PER_MINUTE;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.warn(line));
  const windows = new Map<string, { start: number; count: number }>();
  let refusedTotal = 0;

  return {
    take(source) {
      const at = now();
      let window = windows.get(source);
      if (!window || at - window.start >= WINDOW_MS) {
        windows.delete(source);
        window = { start: at, count: 0 };
        windows.set(source, window);
        while (windows.size > MAX_SOURCES) windows.delete(windows.keys().next().value!);
      }
      window.count += 1;
      if (window.count <= perMinute) return 0;
      return Math.max(1, Math.ceil((window.start + WINDOW_MS - at) / 1000));
    },
    refused(source, code = 'push_notice_key_invalid') {
      refusedTotal += 1;
      log(`[push] ${code} from ${source} (${refusedTotal} refused since start)`);
    },
  };
}
