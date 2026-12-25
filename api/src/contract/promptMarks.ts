// Telling the app's own typed messages (typed.ts) apart from a person's
// when they come back in a transcript: compared with all whitespace
// squeezed out, as a CLI may wrap or re-indent what it was given.

/** The text with every run of whitespace removed. */
export const squeeze = (text: string): string => text.replace(/\s+/g, '');
