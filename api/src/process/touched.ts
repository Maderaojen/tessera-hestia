import { listClaudeSubagents, locateClaudeSubagentFile } from '../providers/claude-subagents.js';
import { listCodexSubagents, readCodexSubagentRecords } from '../providers/codex-subagents.js';
import { resolvedBinding } from '../sync/binding.js';
import type { ManagedSession } from '../records/types.js';
import { readTranscriptProcess } from './cache.js';
import { claudeEditedFiles, claudeWholeTurn } from './claude.js';
import { codexEditedFiles, codexProcessTurns, codexWholeTurn } from './codex.js';
import { readConversationProcess } from './service.js';
import type { ProcessTurn } from './types.js';

// The files a session's conversations changed through their CLI's edit
// tools (Claude Code's Edit/MultiEdit/Write/NotebookEdit, Codex's patches),
// read from the transcripts — those of the active conversation's subagents
// too. A file changed any other way (a shell command, a formatter, git) is
// not seen; the caller says so. Absolute paths, as the CLI wrote them;
// session-touched.ts keeps only those under the project's roots.

export type TranscriptEdit = { file: string; at: string | null };

export type TranscriptEdits = {
  // No conversation had a transcript Hestia reads (Agy, or none yet).
  supported: boolean;
  // Some transcript Hestia should read is gone (its CLI cleaned it up).
  missing: boolean;
  edits: TranscriptEdit[];
};

export async function transcriptEdits(session: ManagedSession): Promise<TranscriptEdits> {
  const result: TranscriptEdits = { supported: false, missing: false, edits: [] };
  for (const conversation of session.conversations ?? []) {
    const read = await readConversationProcess(session, conversation);
    if (read.status === 'unsupported') continue;
    result.supported = true;
    if (read.status !== 'ok') {
      if (read.status === 'transcript_missing') result.missing = true;
      continue;
    }
    const { records, turns } = read.process;
    for (const turn of turns) {
      result.edits.push(...(read.provider === 'claude' ? claudeEditedFiles(records, turn) : codexEditedFiles(records, turn, session.cwd)));
    }
  }
  if (result.supported) result.edits.push(...await subagentEdits(session));
  return result;
}

// The active conversation's subagents, each from its own transcript.
async function subagentEdits(session: ManagedSession): Promise<TranscriptEdit[]> {
  const binding = resolvedBinding(session);
  const provider = binding?.conversation.provider;
  if (!binding) return [];
  const edits: TranscriptEdit[] = [];
  if (provider === 'claude') {
    for (const agent of await listClaudeSubagents(binding.file)) {
      const file = await locateClaudeSubagentFile(binding.file, agent.agentId);
      if (!file) continue;
      const read = await readTranscriptProcess(file, 'claude');
      if (read.status !== 'ok') continue;
      const turns: ProcessTurn[] = read.turns.length > 0 ? read.turns : [claudeWholeTurn(read.records)].filter((turn): turn is ProcessTurn => !!turn);
      for (const turn of turns) edits.push(...claudeEditedFiles(read.records, turn));
    }
  } else if (provider === 'codex') {
    for (const agent of await listCodexSubagents(binding.file)) {
      const records = await readCodexSubagentRecords(binding.file, agent.agentId);
      if (!records) continue;
      const parsed = codexProcessTurns(records);
      const turns: ProcessTurn[] = parsed.length > 0 ? parsed : [codexWholeTurn(records)].filter((turn): turn is ProcessTurn => !!turn);
      for (const turn of turns) edits.push(...codexEditedFiles(records, turn, session.cwd));
    }
  }
  return edits;
}
