import { squeeze } from './promptMarks.js';
import { typedText } from './typed.js';

// A message Hestia itself sends into a conversation, not typed by the user
// (2026-11-22, the user on a failed-checks message in the chat: 「這一筆對話
// 是誰送出的？工單？」): the ledger's word that a ticket's checks failed,
// another session's message passed on. The CLI gets the whole instruction,
// opened by a tag saying what it is — `[Hestia 自動通知 <kind> k=v …]` —
// and closed by the line saying no one typed it; a client reading it back
// from a transcript shows a quiet notice instead of the user's bubble, one
// line from the kind and its values (never from the words of the
// instruction), the instruction itself folded under it. Also the app
// preview's 沒問題，開始測試 handed to its ticket's conversation. One line, like
// every typed message (prompts/typed.json): a newline would submit early.

/** What Hestia tells a conversation, with the values its one line is made from. */
export type HestiaNotice =
  /** A ticket's pull request failed its checks; the session that sent it up goes back to fix it. `pr`: its number, when known. */
  | { kind: 'checks.failed'; pr?: number }
  /** Another session's LLM passed this one a message (`hestia agent tell`). `name`: that session's. */
  | { kind: 'session.message'; name: string }
  /**
   * A message this session passed on (`hestia agent tell`) was dropped
   * (2026-12-15, ADR 0123, extensions/session-mention): `name` the session
   * it was for, `code` relay_dropped, `reason` gone or not_delivered.
   */
  | { kind: 'session.undelivered'; name: string; code: string; reason: string }
  /** The user said 沒問題，開始測試 for a ticket's app preview; its conversation runs the taps, then lands (extensions/app-previews/handoff.ts). */
  | { kind: 'preview.confirmed' }
  /**
   * The user passed a ticket whose work no preview sent on (2026-12-11,
   * the ledger's): its conversation sends it now
   * with its repo's land command.
   */
  | { kind: 'ticket.passed' }
  /**
   * A ticket that waited in line for its project's worktree place has its
   * worktree now (2026-12-12, ADR 0107): the
   * conversation that asked carries on there.
   */
  | { kind: 'worktree.ready' }
  /**
   * A ticket's status didn't keep up (2026-12-12, ADR 0108, the ledger's
   * ticket reconciler): the user's decision
   * nobody took up, or work claimed and then left — the conversation
   * working on it updates the ticket.
   */
  | { kind: 'ticket.check' };

export type HestiaNoticeKind = HestiaNotice['kind'];

/** A notice read back from a transcript: its kind (possibly one this client doesn't know), its values, and the instruction the CLI was given. */
export type ReadHestiaNotice = { kind: string; params: Record<string, string>; body: string };

const KIND = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;
const PARAM = /^[a-z][a-zA-Z0-9]*$/;

function tagOf(notice: HestiaNotice): string {
  const { kind, ...params } = notice;
  const pairs = Object.entries(params)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined && entry[1] !== null)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
  return [kind, ...pairs].join(' ');
}

/** The one line typed into the CLI: the tag, the instruction (its newlines made spaces), and the line saying no one typed it. */
export function hestiaNoticeText(notice: HestiaNotice, body: string): string {
  const instruction = body.replace(/\s*\n\s*/g, ' ').trim();
  return `${typedText('typed.notice.head', { tag: tagOf(notice) })} ${instruction}${typedText('typed.notice.tail')}`;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The tag's fixed words, any run of whitespace in them matching any other (a CLI may wrap what it was given).
const loose = (text: string) => text.trim().split(/\s+/).map(escape).join('\\s+');
const HEAD_SHAPE = typedText('typed.notice.head', { tag: '\u0000' });
const [HEAD_OPEN = '', HEAD_CLOSE = ''] = HEAD_SHAPE.split('\u0000');
const HEAD = new RegExp(`^\\s*${loose(HEAD_OPEN)}\\s*([^\\]]*?)\\s*${loose(HEAD_CLOSE)}\\s*`);
const TAIL = squeeze(typedText('typed.notice.tail'));

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

// What Hestia typed before its notices were tagged (before 2026-11-22),
// still read as its notices: each the very template it was typed from —
// copies of the ledger's `delivery.checks.failed` and session-mention's
// `sessionMention.message.incoming`, kept the same by
// test/contract/hestiaNotice.test.ts — every `{value}` in it matching any
// words, its whitespace any whitespace. Only the values a notice's line is
// made of are kept: those templates carry no pull request's number.
const LEGACY: { kind: HestiaNoticeKind; template: string; keep: readonly string[] }[] = [
  { kind: 'checks.failed', template: typedText('typed.notice.legacyChecksFailed'), keep: [] },
  { kind: 'session.message', template: typedText('typed.notice.legacySessionMessage'), keep: ['name'] },
];

function templateMatcher(template: string): { pattern: RegExp; names: string[] } {
  const names: string[] = [];
  const source = template.split(/(\{\w+\})/).filter(Boolean).map((piece) => {
    const value = /^\{(\w+)\}$/.exec(piece);
    if (value) {
      names.push(value[1]!);
      return '([\\s\\S]+?)';
    }
    // Whitespace anywhere or nowhere, as promptMarks.ts squeeze compares.
    return [...piece.replace(/\s+/g, '')].map(escape).join('\\s*');
  }).join('\\s*');
  return { pattern: new RegExp(`^\\s*${source}\\s*$`), names };
}

const LEGACY_MATCHERS = LEGACY.map((legacy) => ({ ...legacy, ...templateMatcher(legacy.template) }));

function readLegacy(text: string): ReadHestiaNotice | null {
  for (const legacy of LEGACY_MATCHERS) {
    const found = legacy.pattern.exec(text);
    if (!found) continue;
    const params: Record<string, string> = {};
    legacy.names.forEach((name, i) => { if (legacy.keep.includes(name)) params[name] = found[i + 1]!.trim(); });
    return { kind: legacy.kind, params, body: text.trim() };
  }
  return null;
}

/** The notice `text` is, or null for anything else — a message of the user's own. One typed before notices were tagged is read by its template (LEGACY). */
export function readHestiaNotice(text: string): ReadHestiaNotice | null {
  const head = HEAD.exec(text);
  if (!head) return readLegacy(text);
  const [kind, ...pairs] = head[1]!.split(/\s+/).filter(Boolean);
  if (!kind || !KIND.test(kind)) return null;
  const params: Record<string, string> = {};
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    const key = at > 0 ? pair.slice(0, at) : '';
    const value = at > 0 ? decode(pair.slice(at + 1)) : null;
    if (!PARAM.test(key) || value === null) return null;
    params[key] = value;
  }
  let body = text.slice(head[0].length).trimEnd();
  if (squeeze(body).endsWith(TAIL)) body = cutTail(body);
  return { kind, params, body };
}

// The body without the closing line, however it was wrapped: cut where the
// squeezed rest is the tail.
function cutTail(body: string): string {
  for (let at = body.length - 1; at >= 0; at -= 1) {
    const rest = squeeze(body.slice(at));
    if (rest === TAIL) return body.slice(0, at).trimEnd();
    if (rest.length > TAIL.length) break;
  }
  return body;
}
