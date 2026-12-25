// A time as a notification says it: the clock for anything within the next
// 20 hours, the date before it otherwise (a usage limit's reset, a
// carry-on's wake; continuity and delegation word both).
export function formatWakeTime(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (at.getTime() - now.getTime() < 20 * 60 * 60_000) return time;
  return `${at.getMonth() + 1}/${at.getDate()} ${time}`;
}
