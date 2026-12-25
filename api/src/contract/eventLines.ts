// What the append-only event files are, shared by the modules that keep
// them (the ledger's, the project lineage's; docs/specs/work-ledger.md §2,
// lineage.md §6.1, §6.2): where a list's files are and what may name a list,
// what a folder's marker says; the lines' field checks, and how a line is
// sorted — an event this version uses, one kept for a newer version (another
// type or version), or no event at all. Pure, and free of packages (the web
// app bundles src/contract): the caller parses the lines and says what an id is.

export const isString = (value: unknown): value is string => typeof value === 'string';
export const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);
/** Absent, or passing `check`. */
export const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// A list id names a folder: nothing that could reach outside it.
const LIST_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const isListId = (id: string) => LIST_ID.test(id);

// Paths are relative to the module's folder and use `/`.
export const listDir = (listId: string) => `lists/${listId}`;
export const eventsDir = (listId: string) => `${listDir(listId)}/events`;
export const eventsFile = (listId: string, deviceId: string) => `${eventsDir(listId)}/${deviceId}.jsonl`;

/** What a folder's marker file says of it to a version that writes `format` at `version`: written by an older one, the same, a newer one, or not this data at all. */
export function readFormatMarker(marker: unknown, { format, version }: { format: string; version: number }): 'older' | 'same' | 'newer' | 'foreign' {
  if (!isObject(marker) || marker.format !== format) return 'foreign';
  const wrote = marker.version;
  if (typeof wrote !== 'number' || !Number.isInteger(wrote) || wrote < 1) return 'foreign';
  return wrote === version ? 'same' : wrote > version ? 'newer' : 'older';
}

export type EventLineRules = {
  /** The events' `v` this version writes and reads. */
  version: number;
  types: ReadonlySet<string>;
  actors: ReadonlySet<unknown>;
  /** An event's id (the HLC). */
  isId(value: unknown): value is string;
  /** Whether a line of a known type has the fields its type needs. */
  hasFields(raw: Record<string, unknown>): boolean;
};

export type SortedEventLines<E> = { events: E[]; unknown: { id: string; raw: Record<string, unknown> }[]; invalid: number };

/** Sorts parsed lines: no id, or a known type without its fields, is no event; another type or version is kept unread. */
export function sortEventLines<E>(records: readonly Record<string, unknown>[], rules: EventLineRules): SortedEventLines<E> {
  const sorted: SortedEventLines<E> = { events: [], unknown: [], invalid: 0 };
  for (const raw of records) {
    if (!rules.isId(raw.id)) {
      sorted.invalid += 1;
      continue;
    }
    const known = raw.v === rules.version && isString(raw.type) && rules.types.has(raw.type) && rules.actors.has(raw.actor) && isString(raw.at) && isObject(raw.by);
    if (known && rules.hasFields(raw)) sorted.events.push(raw as unknown as E);
    else if (known) sorted.invalid += 1;
    else sorted.unknown.push({ id: raw.id, raw });
  }
  return sorted;
}
