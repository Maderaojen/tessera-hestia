// Naming sessions from their latest turns, on the
// AI-assist account. Optional and removable as a whole: a built-in
// extension (api/src/extensions/session-naming/) with its routes under
// /api/session-naming; GET /meta lists SESSION_NAMING_CAPABILITY while it
// is there. What it makes shows as a session's `autoTitle`; a name the
// user gives (`alias`) always comes first and stops the automatic one.

export const SESSION_NAMING_MODULE_ID = 'session-naming';
export const SESSION_NAMING_CAPABILITY = 'session_naming';
export type SessionNamingCapability = typeof SESSION_NAMING_CAPABILITY;

/** How many suggestions POST …/suggest answers with, at most. */
export const SESSION_NAME_SUGGESTIONS = 3;
/** A name's length, in characters (code points), at most. */
export const SESSION_NAME_MAX_CHARS = 40;

/** GET /session-naming/settings; PUT takes it. */
export type SessionNamingSettings = {
  // Name the sessions without an alias in the background, and keep the
  // name up to date with their latest turns. On by default; nothing runs
  // until an AI-assist account is picked.
  auto: boolean;
};

/** POST /session-naming/sessions/:id/suggest: names for it, best first. */
export type SessionNameSuggestions = { titles: string[] };
