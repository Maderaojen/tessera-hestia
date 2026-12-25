// What is pinned on a host, the same on every device that looks at it
// (ADR 0128; docs/specs/session-list.md §4, docs/plans/files-and-start.md
// 「檔案分頁對齊工作階段」): the session list's pinned sessions and the
// 檔案 tab's pinned files. Optional and removable as a whole: a built-in
// module (api/src/extensions/pins/) with its routes under /api/pins; GET
// /meta lists PINS_CAPABILITY while it is there. Without it the app keeps
// its pins on each device, as before.
//
// Changed one pin at a time (never the whole list), so two devices
// changing pins at once both land. How the pins show (held at the top,
// folded, their look) is each device's own, not here.

export const PINS_MODULE_ID = 'pins';
export const PINS_CAPABILITY = 'pins';
export type PinsCapability = typeof PINS_CAPABILITY;

export const PIN_KINDS = ['sessions', 'files'] as const;
export type PinKind = (typeof PIN_KINDS)[number];

export function isPinKind(value: unknown): value is PinKind {
  return typeof value === 'string' && (PIN_KINDS as readonly string[]).includes(value);
}

/**
 * A pinned file: a project's by its path in the project (relative, so it
 * is the same file in any checkout of the project), or a file in no
 * project (`project` null) by its whole path.
 */
export type FilePinDto = { project: string | null; path: string };

/** GET /pins, and every change's answer: the host's pins, each kind in its order. */
export type HostPins = { sessions: string[]; files: FilePinDto[] };

/** At most this many of each kind; one more is refused (`pins_full`, `limit`). */
export const PINS_MAX = 200;

/** A pin of a kind, as sent: a session's id, or a file. */
export type PinOf<K extends PinKind> = K extends 'sessions' ? string : FilePinDto;

/**
 * POST /pins/:kind: `pin` pinned — before `before` (one of the pins), else
 * last; one already pinned is moved there. A session pinned must have a
 * record on the host (in the trash or not; else 404 not_found). Answered
 * with HostPins.
 *
 * DELETE /pins/sessions/:sessionId and DELETE /pins/files?path=&project=
 * (no `project`: a file in none): unpinned, answered with HostPins.
 * Nothing pinned there is no error.
 */
export type AddPinRequest<K extends PinKind = PinKind> = { pin: PinOf<K>; before?: PinOf<K> | null };
