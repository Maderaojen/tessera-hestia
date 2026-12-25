// The longest session id a request may name: one rule for every route (ours are
// UUIDs; a longer one is refused before it is looked up).
export const SESSION_ID_MAX_CHARS = 256;
