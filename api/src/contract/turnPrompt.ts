// One turn of a conversation as text handed to an LLM: its words, and how a
// text too long for a prompt is cut. One rule for every feature that reads
// turns to a model: the conversation recap (src/extensions/recap/prompt.ts)
// and the project lineage's. How many characters each keeps, and the words
// that mark a cut, are the caller's (its tunables and its prompt files): they
// are parameters here. Counts are in characters (code points), not UTF-16 units. Imports
// nothing.

/** A turn as stored: its user's message, the follow-ups sent while it was answered, and the reply. */
export type TurnLike = {
  user: { text: string };
  followUps?: readonly { text: string }[];
  assistant: { text: string };
};

/** One turn's words: the user's first message, its follow-ups, the reply. */
export type TurnTexts = { user: string; followUps: string[]; assistant: string };

export function turnTextsOf(turn: TurnLike): TurnTexts {
  return { user: turn.user.text, followUps: (turn.followUps ?? []).map((one) => one.text), assistant: turn.assistant.text };
}

/** Everything the user said in a turn, in order: the first message, then the follow-ups (empty ones kept). */
export function userTextsOf(turn: TurnLike): string[] {
  return [turn.user.text, ...(turn.followUps ?? []).map((one) => one.text)];
}

/** Everything the user said in a turn as one text, a line between messages, empty ones left out. */
export function joinedUserText(texts: readonly string[]): string {
  return texts.filter(Boolean).join('\n');
}

const chars = (text: string) => Array.from(text);

/** The start of `text`, `max` characters, `mark` after it when cut. */
export function cutStart(text: string, max: number, mark: string): string {
  const all = chars(text);
  return all.length <= max ? text : `${all.slice(0, max).join('')}${mark}`;
}

/** The end of `text`, `max` characters, `mark` before it when cut. */
export function cutEnd(text: string, max: number, mark: string): string {
  const all = chars(text);
  return all.length <= max ? text : `${mark}${all.slice(all.length - max).join('')}`;
}

/** The start and the end of `text`, `max` characters in all, half each, `mark` on its own line between (a reply's conclusion is at its end). */
export function cutMiddle(text: string, max: number, mark: string): string {
  const all = chars(text);
  if (all.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${all.slice(0, half).join('')}\n${mark}\n${all.slice(all.length - (max - half)).join('')}`;
}

/**
 * Several texts cut together to `max` characters, keeping the start: those
 * that fit whole, the one that doesn't cut with `mark` after it, the rest
 * left out (the mark then goes after the last one kept).
 */
export function cutStartTogether(texts: readonly string[], max: number, mark: string): string[] {
  const out: string[] = [];
  let left = max;
  for (const text of texts) {
    const length = chars(text).length;
    if (length <= left) {
      out.push(text);
      left -= length;
      continue;
    }
    if (left > 0) out.push(cutStart(text, left, mark));
    else if (out.length > 0) out[out.length - 1] += mark;
    else out.push(mark);
    break;
  }
  return out;
}
