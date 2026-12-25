// A colour per session, the user's own, for telling cards apart at a
// glance. Decoration only: it means nothing
// to Hestia, and a session's status keeps its own marks. Optional and
// removable as a whole: a built-in module (api/src/extensions/session-colors/)
// with its routes under /api/session-colors; GET /meta lists
// SESSION_COLORS_CAPABILITY while it is there.
//
// The colours are a fixed palette, named, never a hex value: the app draws
// each from its own tokens, made for the light and the dark theme. A host
// may know colours an older app doesn't; the app shows none for those.

export const SESSION_COLORS_MODULE_ID = 'session-colors';
export const SESSION_COLORS_CAPABILITY = 'session_colors';
export type SessionColorsCapability = typeof SESSION_COLORS_CAPABILITY;

export const SESSION_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'] as const;
export type SessionColor = (typeof SESSION_COLORS)[number];

export function isSessionColor(value: unknown): value is SessionColor {
  return typeof value === 'string' && (SESSION_COLORS as readonly string[]).includes(value);
}

/** GET /session-colors: every session that has a colour, by its id. */
export type SessionColorsList = { colors: Record<string, SessionColor> };
/** PUT /session-colors/:sessionId; null takes the colour off. */
export type SetSessionColor = { color: SessionColor | null };
/** Its answer: the session's colour now. */
export type SessionColorSet = { sessionId: string; color: SessionColor | null };
