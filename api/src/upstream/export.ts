import type { Turn } from '../contract/sessions.js';
import { prompt } from '../i18n/index.js';
import { quoteLines } from '../i18n/brief-words.js';

// The whole recorded conversation as text (`hestia conversation show`,
// ADR 0023): what a brief points at instead of copying it.

export type ConversationExportInput = {
  fromLabel: string | null;
  cwd: string;
  now: Date;
  turns: readonly Turn[];
};

function turnBlock(turn: Turn): string[] {
  const quote = (text: string) => quoteLines(text.trim());
  const lines = [prompt('transcript.turn.user', { turn: turn.index }), '', quote(turn.user.text), ''];
  for (const followUp of turn.followUps ?? []) lines.push(prompt('transcript.turn.followUp'), '', quote(followUp.text), '');
  lines.push(prompt(turn.assistant.interrupted ? 'transcript.turn.replyInterrupted' : 'transcript.turn.reply', { turn: turn.index }), '');
  lines.push(turn.assistant.text.trim() ? quote(turn.assistant.text) : prompt('transcript.turn.noText'), '');
  return lines;
}

/** The whole recorded conversation, every turn in full, oldest first. */
export function formatConversationExport(input: ConversationExportInput): string {
  const lines = [
    prompt('transcript.export.heading'),
    '',
    prompt('transcript.export.cli', { cli: input.fromLabel ?? prompt('transcript.export.unknown') }),
    prompt('transcript.export.cwd', { cwd: input.cwd }),
    prompt('transcript.export.exportedAt', { time: input.now.toISOString() }),
    prompt('transcript.export.turns', { count: input.turns.length }),
    '',
  ];
  for (const turn of input.turns) lines.push(...turnBlock(turn));
  return lines.join('\n');
}
