// Finding words in text, the one way the API and its clients do it: the find bar over the chat, the
// host's conversation search (GET /sessions/search), ⌘K's ranking and
// marks, and the lists' filters all fold text here.
//
// - foldFindChar: one character as find compares it — NFKC (「ＡＰＩ」 is
//   「API」), lower case, any white space a plain space. A character at a
//   time, so what is found maps back to the characters it came from
//   (foldText / foldedMatches).
// - textAsShown: a message's text as the chat shows it — a reply's
//   Markdown read as its text (a link its text, a picture nothing, no `**`,
//   backticks, `#` or list markers), the person's own messages as typed — so a count is of
//   what can be seen. No Markdown package (this directory has no runtime
//   dependencies): a small reading of the syntax the chat renders, held to
//   the chat's own rendering by web's textFind.compat.spec.ts.
// - findPlaces: every message of some conversations where a query is, and
//   how many times.
//
// Plain TypeScript, no imports: see index.ts.

/** A query's length, in characters (code points), at most. */
export const FIND_MAX_QUERY = 128;

const SPACE = /\s/u;

/** One character as find compares it: NFKC, lower case; white space a single space. */
export function foldFindChar(char: string): string {
  if (SPACE.test(char)) return ' ';
  return char.normalize('NFKC').toLowerCase();
}

/**
 * `text` folded a character at a time by `fold` (to '': left out), with,
 * for each code unit of `folded`, the range of `text` it came from.
 * `collapseSpaces`: a space folded right after another (or first) is left
 * out, so a run of white space is one space.
 */
export type FoldedText = { folded: string; starts: readonly number[]; ends: readonly number[] };
export function foldText(text: string, fold: (char: string) => string, options: { collapseSpaces?: boolean } = {}): FoldedText {
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (const char of text) {
    let units = fold(char);
    if (options.collapseSpaces && units === ' ' && (folded === '' || folded.endsWith(' '))) units = '';
    for (let unit = 0; unit < units.length; unit++) {
      starts.push(at);
      ends.push(at + char.length);
    }
    folded += units;
    at += char.length;
  }
  return { folded, starts, ends };
}

/**
 * Where `needle` (folded already) is in a folded text, as ranges of the
 * text it was folded from, `[start, end)`; each found after the one
 * before (they don't overlap).
 */
export function foldedMatches(text: FoldedText, needle: string): [number, number][] {
  const ranges: [number, number][] = [];
  if (!needle) return ranges;
  for (let found = text.folded.indexOf(needle); found >= 0; found = text.folded.indexOf(needle, found + needle.length)) {
    ranges.push([text.starts[found]!, text.ends[found + needle.length - 1]!]);
  }
  return ranges;
}

/** `text` as find compares it (foldFindChar, white space runs one space). */
export function foldForFind(text: string): string {
  return foldText(text, foldFindChar, { collapseSpaces: true }).folded;
}

/** What to look for, for what was typed: folded, without white space at its ends; '' for nothing. */
export function findNeedle(query: string): string {
  return foldForFind(query).trim();
}

/** How many times `needle` (findNeedle's) is in `text`. */
export function countFound(text: string, needle: string): number {
  if (!needle) return 0;
  const folded = foldForFind(text);
  let count = 0;
  for (let found = folded.indexOf(needle); found >= 0; found = folded.indexOf(needle, found + needle.length)) count++;
  return count;
}

/** Whether every word of `query` (split at white space) is in one of `texts`, as find compares them. */
export function hasEveryWord(query: string, texts: readonly (string | null | undefined)[]): boolean {
  const words = findNeedle(query).split(' ').filter(Boolean);
  if (!words.length) return true;
  const folded = texts.map((text) => foldForFind(text ?? ''));
  return words.every((word) => folded.some((text) => text.includes(word)));
}

export type FindPart = 'user' | 'followUp' | 'assistant';

/** A message's text as the chat shows it: a reply's Markdown read as its text; the person's own messages as typed. */
export function textAsShown(text: string, part: FindPart): string {
  return part === 'assistant' ? markdownAsShown(text) : text;
}

// ---- A reply's Markdown as its text -------------------------------------

// Escaped punctuation stands in the private use area while the syntax is
// read, so `\*` is never emphasis; put back at the end.
const ESCAPED_BASE = 0xe000;
const ESCAPE = /\\([!-/:-@[-`{-~])/g;
const UNESCAPE = /[-]/g;
const ENTITY = /&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[0-9a-f]{1,6});/gi;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function entity(_match: string, name: string): string {
  const lower = name.toLowerCase();
  if (lower in NAMED) return NAMED[lower]!;
  const code = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
}

// What a line's inline syntax reads as, outside code spans.
function inlineText(text: string): string {
  return text
    // Pictures: nothing (the chat draws the picture, no words to mark); links: their text.
    .replace(/!\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, '')
    .replace(/\[([^\]]+)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/!?\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    // <https://…>: the address.
    .replace(/<((?:https?|mailto|file):[^>\s]+)>/gi, '$1')
    // HTML tags themselves show nothing.
    .replace(/<\/?[a-z][^>]*>/gi, '')
    // Emphasis and strike-through: the words.
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, (match, mark: string, inner: string, at: number, whole: string) => {
      if (mark === '__' && (/\w/.test(whole[at - 1] ?? '') || /\w/.test(whole[at + match.length] ?? ''))) return match;
      return inner;
    })
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/\*(?=[^\s*])([^*]*?[^\s*])\*/g, '$1')
    .replace(/\*(?=[^\s*])([^\s*])\*/g, '$1')
    .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_]|[^\s_])_(?!\w)/g, '$1$2');
}

// A line's inline parts: code spans as they are, the rest read as text.
function lineText(line: string): string {
  let shown = '';
  let at = 0;
  for (const match of line.matchAll(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g)) {
    shown += inlineText(line.slice(at, match.index));
    const code = match[2]!;
    // One space each side is the span's padding, not its text.
    shown += /^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code;
    at = match.index + match[0].length;
  }
  return shown + inlineText(line.slice(at));
}

/** A reply's Markdown as the chat shows it, as text: blocks a line each. */
export function markdownAsShown(markdown: string): string {
  const escaped = markdown.replace(/\r\n?/g, '\n').replace(ESCAPE, (_match, char: string) => String.fromCharCode(ESCAPED_BASE + char.charCodeAt(0)));
  const shown: string[] = [];
  let fence: string | null = null;
  for (const line of escaped.split('\n')) {
    if (fence !== null) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1]![0] === fence[0] && close[1]!.length >= fence.length) fence = null;
      else shown.push(line);
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1]!;
      continue;
    }
    // A rule, a setext heading's underline, a table's alignment row: nothing to read.
    if (/^ {0,3}([-*_])(?: *\1){2,} *$/.test(line) || /^ {0,3}=+ *$/.test(line)) continue;
    if (line.includes('-') && /^ *\|?(?: *:?-+:? *\|)+ *(?::?-+:? *)?\|? *$/.test(line)) continue;
    let text = line.replace(/^ {0,3}#{1,6}(?:\s+|$)/, '').replace(/\s+#+\s*$/, '');
    // Quotes and list markers, nested ones too (「> - item」), and a task's box.
    for (let before = ''; before !== text;) {
      before = text;
      text = text.replace(/^\s*>\s?/, '').replace(/^\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)(?:\[[ xX]\]\s+)?/, '');
    }
    if (/^\s*\|.*\|\s*$/.test(text)) text = text.trim().slice(1, -1).split('|').map((cell) => cell.trim()).join(' ');
    shown.push(lineText(text));
  }
  return shown.join('\n')
    .replace(ENTITY, entity)
    .replace(UNESCAPE, (char) => String.fromCharCode(char.charCodeAt(0) - ESCAPED_BASE));
}

// ---- Where in some conversations -----------------------------------------

/** A turn as find reads it (a stored turn, or one the chat has). */
export type FindTurn = {
  index: number;
  user: { text: string };
  followUps?: readonly { text: string }[];
  assistant: { text: string };
};

/** A message where the words are, and how many times. */
export type FindPlace = { conversationId: string; turnIndex: number; part: FindPart; followUpIndex: number | null; count: number };

/** Each message of a turn, in the order the chat shows them, with its text as shown. */
export function* turnMessages(turn: FindTurn): Generator<{ part: FindPart; followUpIndex: number | null; text: string }> {
  yield { part: 'user', followUpIndex: null, text: turn.user.text };
  const followUps = turn.followUps ?? [];
  for (let index = 0; index < followUps.length; index++) yield { part: 'followUp', followUpIndex: index, text: followUps[index]!.text };
  if (turn.assistant.text) yield { part: 'assistant', followUpIndex: null, text: markdownAsShown(turn.assistant.text) };
}

/** Every message of `conversations` (in the order given, turns as given) where `needle` (findNeedle's) is. */
export function findPlaces(conversations: readonly { id: string; turns: readonly FindTurn[] }[], needle: string): FindPlace[] {
  const places: FindPlace[] = [];
  if (!needle) return places;
  for (const conversation of conversations) {
    for (const turn of conversation.turns) {
      for (const message of turnMessages(turn)) {
        const count = countFound(message.text, needle);
        if (count) places.push({ conversationId: conversation.id, turnIndex: turn.index, part: message.part, followUpIndex: message.followUpIndex, count });
      }
    }
  }
  return places;
}
