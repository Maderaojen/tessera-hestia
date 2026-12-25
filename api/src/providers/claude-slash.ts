import { textFromContent } from './msg.js';

// Claude Code's slash commands as its transcript records them (verified
// 2.1.319 in an isolated tmux, 2026-11-09; cli-version-alignment.md;
// samples in test/fixtures/slash-commands/):
// - one the CLI runs itself (/context, /model, /config, /compact, /cost …):
//   `<command-name>/x</command-name>…` — a `system` local_command record, or
//   a user one after a meta `<local-command-caveat>` — with its output in a
//   `<local-command-stdout>` record after it. Not conversation.
// - one that prompts the model (a custom command, a skill, /init …): a user
//   record `<command-message>x</command-message>\n<command-name>/x</command-name>`
//   (`<command-args>…</command-args>` when given), the prompt it expands to
//   in the meta user record after it, and no output record. The person's
//   turn, read as they typed it: "/x args".
// - /compact typed at an idle prompt also leaves a plain "/compact" user
//   record before its own records: an echo of the same command.
// /exit is not written at all (2.1.319; 2.1.310 wrote it as a user record).

const COMMAND_NAME = /<command-name>(\/[^<\s]+)<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;
const TYPED_COMMAND = /^(\/[\w:.-]+)(?:\s|$)/;
// How far past a command its own records are looked for: they are written
// together, a few attachments between them (a compaction's summary too).
const LOOKAHEAD = 40;

type Rec = Record<string, unknown>;

function asRec(value: unknown): Rec | null {
  return value && typeof value === 'object' ? (value as Rec) : null;
}

function recordText(rec: Rec): string {
  if (rec.type === 'system') return typeof rec.content === 'string' ? rec.content : '';
  if (rec.type !== 'user') return '';
  return textFromContent(asRec(rec.message)?.content);
}

/** The first record after `index`, up to the reply, that is `found`. */
function findAheadUntilReply(records: readonly unknown[], index: number, found: (rec: Rec, text: string) => boolean): Rec | null {
  for (let j = index + 1; j < records.length && j <= index + LOOKAHEAD; j++) {
    const rec = asRec(records[j]);
    if (!rec || rec.isSidechain === true) continue;
    if (rec.type === 'assistant') return null;
    if (found(rec, recordText(rec))) return rec;
  }
  return null;
}

/** Whether the records after `index`, up to the reply, include `found`. */
function aheadUntilReply(records: readonly unknown[], index: number, found: (rec: Rec, text: string) => boolean): boolean {
  return findAheadUntilReply(records, index, found) !== null;
}

/**
 * A slash command that prompts the model, as the person typed it ("/x args"),
 * when the user record at `index` is one; null for anything else (a command
 * the CLI runs itself included).
 */
export function claudeSlashPrompt(records: readonly unknown[], index: number): string | null {
  const rec = asRec(records[index]);
  if (!rec || rec.type !== 'user' || rec.isMeta === true) return null;
  const text = recordText(rec);
  if (!text.trimStart().startsWith('<command-')) return null;
  const name = COMMAND_NAME.exec(text)?.[1];
  if (!name) return null;
  if (aheadUntilReply(records, index, (_rec, ahead) => ahead.includes('<local-command-stdout>'))) return null;
  const args = COMMAND_ARGS.exec(text)?.[1]?.trim();
  return args ? `${name} ${args}` : name;
}

/** The plain "/x" user record a command typed at an idle prompt leaves ahead of its own records. */
export function isClaudeSlashEcho(records: readonly unknown[], index: number): boolean {
  const rec = asRec(records[index]);
  if (!rec || rec.type !== 'user' || rec.isMeta === true) return false;
  const name = TYPED_COMMAND.exec(recordText(rec).trim())?.[1];
  if (!name) return false;
  return aheadUntilReply(records, index, (_rec, ahead) => COMMAND_NAME.exec(ahead)?.[1] === name);
}

/**
 * Each command the CLI ran itself, at its `<local-command-stdout>` record:
 * written once the command is done (a /compact's after the compaction).
 * One that prompts the model has no such record and is not among them.
 */
export function claudeLocalCommandEnds(records: readonly unknown[]): { command: string; at: string }[] {
  const ends: { command: string; at: string }[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = asRec(records[i]);
    if (!rec || rec.isMeta === true || rec.isSidechain === true) continue;
    const text = recordText(rec);
    if (!text.trimStart().startsWith('<command-')) continue;
    const name = COMMAND_NAME.exec(text)?.[1];
    if (!name) continue;
    const output = findAheadUntilReply(records, i, (_rec, ahead) => ahead.includes('<local-command-stdout>'));
    if (output && typeof output.timestamp === 'string') ends.push({ command: name, at: output.timestamp });
  }
  return ends;
}
