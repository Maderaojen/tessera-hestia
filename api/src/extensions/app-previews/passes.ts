import { previewTicketIds, type PreviewSeen } from '../../contract/appPreviews.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { ListedRecord, PreviewStore } from './store.js';

// 一個通過 (ADR 0099, 2026-12-05): whether a preview was decided is its
// tickets' own 通過 (the ledger's accepted, asked through
// ModuleHost.tickets.about's `passedAt`), not a file of the preview's. A
// build said 沒問題 the older way (seen.json, written before or by an app
// from before) still counts: data on disk keeps its meaning. With no
// ledger to ask, only that.

type About = NonNullable<ModuleHost['tickets']>['about'];

/** Each record as decided: its seen.json for this build, else the earliest pass among its tickets (`passedAt` by ticket). */
export function withPasses(records: readonly ListedRecord[], passedAt: ReadonlyMap<string, string>): ListedRecord[] {
  return records.map((record) => {
    if (record.seen) return record;
    const passes = previewTicketIds(record).flatMap((ticket) => { const at = passedAt.get(ticket); return at ? [at] : []; }).sort();
    const seen: PreviewSeen | null = passes.length ? { at: passes[0]! } : null;
    return seen ? { ...record, seen } : record;
  });
}

/** Each record with its tickets' numbers (ADR 0100): its own, else the ledger's (`refs` by ticket) for one built before, in its tickets' order. */
export function withRefs(records: readonly ListedRecord[], refs: ReadonlyMap<string, string>): ListedRecord[] {
  return records.map((record) => {
    if (record.refs?.length) return record;
    const known = previewTicketIds(record).flatMap((ticket) => { const ref = refs.get(ticket); return ref ? [ref] : []; });
    return known.length ? { ...record, refs: known } : record;
  });
}

/** What the ledger says of `records`' tickets, asked once: when each was passed, and its number. One that can't be asked: none known (the list never fails for it). */
export async function ticketFactsOf(records: readonly ListedRecord[], about: About | undefined): Promise<{ passedAt: Map<string, string>; refs: Map<string, string> }> {
  const facts = { passedAt: new Map<string, string>(), refs: new Map<string, string>() };
  const tickets = [...new Set(records.flatMap(previewTicketIds))];
  if (!about || !tickets.length) return facts;
  for (const brief of await about(tickets).catch(() => [])) {
    if (brief.passedAt) facts.passedAt.set(brief.id, brief.passedAt);
    if (brief.ref) facts.refs.set(brief.id, brief.ref);
  }
  return facts;
}

/** When each of `records`' tickets was passed (ticketFactsOf). */
export async function passesOf(records: readonly ListedRecord[], about: About | undefined): Promise<Map<string, string>> {
  return (await ticketFactsOf(records, about)).passedAt;
}

/** The store's list, each record as decided (withPasses) and with its tickets' numbers (withRefs). */
export async function listDecided(store: PreviewStore, about: About | undefined): Promise<ListedRecord[]> {
  const records = await store.list();
  const facts = await ticketFactsOf(records, about);
  return withRefs(withPasses(records, facts.passedAt), facts.refs);
}

/**
 * The previews a pass of `tickets` sends (ModuleHost.tickets.passed): those
 * of any of them not decided already the older way (seen.json: their
 * conversation was told then), each once.
 */
export function previewsToSend(records: readonly ListedRecord[], tickets: readonly string[]): ListedRecord[] {
  const passed = new Set(tickets);
  return records.filter((record) => !record.seen && previewTicketIds(record).some((ticket) => passed.has(ticket)));
}
