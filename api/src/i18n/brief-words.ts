import type { RepoFileChange } from '../contract/repo.js';
import { prompt } from './index.js';

// What every brief for an LLM words the same way (a branch line's, a
// delegate's and a handoff's): a quote and where it was cut, an uncommitted
// file, and where the upstream conversation can be read (ADR 0023: they
// point at it instead of copying it). Its words are in
// i18n/prompts/upstream.json. Here, beside its words, so a built-in module
// can use it too (ADR 0070).

/** Text as a Markdown quote, line by line. */
export function quoteLines(text: string): string {
  return text.split('\n').map((line) => `> ${line}`).join('\n');
}

/** One uncommitted file as a brief lists it (a handoff's and a branch line's brief). */
export function change(file: RepoFileChange): string {
  const kinds = [file.staged && `staged ${file.staged}`, file.unstaged && file.unstaged].filter(Boolean).join(', ');
  return prompt('upstream.brief.changedFile', { file: `${file.origPath ? `${file.origPath} → ` : ''}${file.path}`, kinds });
}

// A user's request is quoted up to this many characters.
export const LAST_REQUEST_MAX = 1000;

/** `text` trimmed, and cut at `max` characters with a note that it was. */
export function cut(text: string, max: number, note = prompt('upstream.cut.omitted')): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}${note}` : trimmed;
}

export type UpstreamLocationsInput = {
  // The first, recommended way to read it: the text of the list's first
  // item, a `hestia conversation show` command and what it prints.
  command: string;
  // Its files, as upstream/view.ts found them.
  view: { archiveFile: string | null; transcriptFile: string | null; transcriptFormat: 'jsonl' | 'sqlite' | null };
};

/** 「上游對話紀錄在哪裡」: the command first, then the files, in the order to try them. */
export function formatUpstreamLocations(input: UpstreamLocationsInput): string[] {
  const { view } = input;
  const lines = ['', prompt('upstream.locations.heading'), '', prompt('upstream.locations.intro'), ''];
  lines.push(`1. ${input.command}`);
  let n = 2;
  if (view.archiveFile) lines.push(prompt('upstream.locations.archive', { n: n++, file: view.archiveFile }));
  if (view.transcriptFile) {
    lines.push(prompt(view.transcriptFormat === 'sqlite' ? 'upstream.locations.transcriptSqlite' : 'upstream.locations.transcriptJsonl', { n: n++, file: view.transcriptFile }));
  }
  return lines;
}
