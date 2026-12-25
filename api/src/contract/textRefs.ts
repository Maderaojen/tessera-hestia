// What a text's `#28`, `PR #494` and `Q-T128` refer to (docs/specs/
// chat-refs.md §1): the one grammar every reader of free text uses — the
// conversation's replies and messages as the app shows them, and whoever
// else wants to know the same. Only a reading of the text: what is stored,
// what a CLI prints, what an LLM is told and the conversation's record
// stay `#28` (the user: 「如果系統內定義還是 #28 的工作階段，但是只有在顯示把
// #拿掉 變成可點連結 … llm不用改」). A match's `text` is the part of the
// text it stands for, so a copy gives it back as it was written.
//
// The kinds (a closed set, so a reader can say how each looks):
//   session  `工作階段 #28`, `對話 #28`, `session #28`: said to be one by the
//            words just before it (`explicit`). A bare `#28` is one only
//            when the reader's project really has session 28
//            (`explicit: false`, the reader checks), and never in a text
//            that speaks of pull requests at all (`pullRequestContext`):
//            there a bare `#28` could be either, so it stays text.
//   pr       `PR #494`, `pull request #494`, `MR #12`, `owner/repo#494`.
//   ticket   `Q-T128` (`#Q-T128` too): a ticket's number as the
//            ledger writes it.
// Anything else with a `#` — `abc#12`, `&#12;`, `#2a2a2a`, `#28-30`,
// `#1.5` — is not a reference. Pure functions, no imports: they may move
// to a shared package as they are (no product's words in them).

export type TextRefKind = 'session' | 'pr' | 'ticket';

export type TextRefMatch = {
  kind: TextRefKind;
  /** Where it is in the text: [start, end). */
  start: number;
  end: number;
  /** The text it stands for, as written (`PR #494`, `#28`, `Q-T128`): what a copy gives back. */
  text: string;
  /** Its number: the session's, the pull request's, the ticket's count. */
  n: number;
  /** A session said to be one by the words before it; false for a bare `#28`. Always true for the other kinds. */
  explicit: boolean;
  /** A pull request written `owner/repo#494`: `owner/repo`. */
  repo?: string;
  /** A ticket: its host's code (`Q`). */
  code?: string;
};

const MAX_DIGITS = 7;
// `#28`, not followed by more of a word (`#28a`, `#28-30`) or a decimal (`#1.5`).
const HASH_NUMBER = new RegExp(`#(\\d{1,${MAX_DIGITS}})(?![\\w-])(?!\\.\\d)`, 'g');
// A ticket's number in text: one capital letter, `-T`, its count.
const TICKET_IN_TEXT = new RegExp(`#?([A-Z])-T(\\d{1,${MAX_DIGITS}})(?![\\w-])(?!\\.\\d)`, 'g');
// What may not come right before a reference: more of a word, an entity (`&#12;`), a path or address (`/page#12`).
const GLUED = /[\p{L}\p{N}_&/#-]/u;
// Letters a bare `#` follows in a repo's name: `owner/repo#494`.
const REPO_BEFORE = /([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)$/;
// The words that make a `#N` right after them a pull request's, or a session's.
const PR_WORDS = /(?:^|[^\p{L}\p{N}_])(PR|pull request|MR)\s*$/iu;
const SESSION_WORDS = /(?:工作階段|對話|session)\s*$/i;
// The text speaks of pull requests: a bare `#N` in it could be one.
const PR_CONTEXT = /(?:^|[^\p{L}\p{N}_])(?:PRs?|pull requests?|MR)(?![\p{L}\p{N}_])|\/pull\/\d/iu;
// How far back the words before a `#` are looked for.
const LOOK_BACK = 24;

/** Whether `text` speaks of pull requests anywhere (a bare `#N` in it is then left as text). */
export function pullRequestContext(text: string): boolean {
  return PR_CONTEXT.test(text);
}

function isCJK(char: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char);
}

function glued(text: string, at: number): boolean {
  const before = text[at - 1];
  return !!before && GLUED.test(before) && !isCJK(before);
}

/**
 * The references in `text`, in order. `context`: the whole text a piece is
 * part of, when `text` is only a piece of it (a paragraph of a reply): a
 * bare `#N` is left as text when the whole of it speaks of pull requests.
 */
export function scanTextRefs(text: string, context: string = text): TextRefMatch[] {
  const found: TextRefMatch[] = [];
  const prContext = pullRequestContext(context);
  for (const match of text.matchAll(TICKET_IN_TEXT)) {
    const start = match.index;
    if (glued(text, start)) continue;
    const n = Number(match[2]);
    if (n < 1) continue;
    found.push({ kind: 'ticket', start, end: start + match[0].length, text: match[0], n, explicit: true, code: match[1] });
  }
  for (const match of text.matchAll(HASH_NUMBER)) {
    const at = match.index;
    const n = Number(match[1]);
    const end = at + match[0].length;
    if (n < 1 || found.some((other) => at >= other.start && at < other.end)) continue;
    const before = text.slice(Math.max(0, at - LOOK_BACK), at);
    if (glued(text, at)) {
      const repo = REPO_BEFORE.exec(text.slice(0, at));
      if (!repo || glued(text, at - repo[1]!.length) || text[at - repo[1]!.length - 1] === '.') continue;
      const start = at - repo[1]!.length;
      found.push({ kind: 'pr', start, end, text: text.slice(start, end), n, explicit: true, repo: repo[1] });
      continue;
    }
    const pr = PR_WORDS.exec(before);
    if (pr) {
      const start = at - (before.length - before.lastIndexOf(pr[1]!));
      found.push({ kind: 'pr', start, end, text: text.slice(start, end), n, explicit: true });
      continue;
    }
    if (SESSION_WORDS.test(before)) {
      found.push({ kind: 'session', start: at, end, text: match[0], n, explicit: true });
      continue;
    }
    if (prContext) continue;
    found.push({ kind: 'session', start: at, end, text: match[0], n, explicit: false });
  }
  return found.sort((a, b) => a.start - b.start);
}

/** `#28`: how a session's number is written in what is stored, sent to a CLI or told to an LLM (never changed by the display). */
export const sessionRefText = (n: number): string => `#${n}`;
