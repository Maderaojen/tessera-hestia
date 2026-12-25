import type { PublicTurn } from '../contract/index.js';
import { listClaudeSubagents, locateClaudeSubagentFile } from '../providers/claude-subagents.js';
import { readCodexSubagentRecords } from '../providers/codex-subagents.js';
import { resolvedBinding } from '../sync/binding.js';
import type { ManagedSession } from '../records/types.js';
import { readTranscriptProcess, type ProcessProvider } from './cache.js';
import { claudeItemDetail, claudeWholeTurn } from './claude.js';
import { codexProcessTurns, codexWholeTurn } from './codex.js';
import type { ProcessTurn } from './types.js';

// A subagent's own transcript read the same way as a conversation's
// (subagent view): its texts split into
// reply and progress, its tools and thinking. Only a subagent of the
// session's active conversation, as the subagent view itself (its id must
// be one that conversation's transcript names; never a path).
export type SubagentProcess = { provider: ProcessProvider; records: readonly unknown[]; turns: ProcessTurn[] };

export async function readSubagentProcess(session: ManagedSession, agentId: string): Promise<SubagentProcess | null> {
  const binding = resolvedBinding(session);
  const provider = binding?.conversation.provider;
  if (!binding || (provider !== 'claude' && provider !== 'codex')) return null;
  if (provider === 'claude') {
    if (!(await listClaudeSubagents(binding.file)).some((agent) => agent.agentId === agentId)) return null;
    const file = await locateClaudeSubagentFile(binding.file, agentId);
    if (!file) return null;
    const read = await readTranscriptProcess(file, 'claude');
    if (read.status !== 'ok') return null;
    const whole = read.turns.length === 0 ? claudeWholeTurn(read.records) : null;
    return { provider, records: read.records, turns: whole ? [whole] : read.turns };
  }
  const records = await readCodexSubagentRecords(binding.file, agentId);
  if (!records) return null;
  const turns = codexProcessTurns(records);
  const whole = turns.length === 0 ? codexWholeTurn(records) : null;
  return { provider, records, turns: whole ? [whole] : turns };
}

/** The subagent's turns as the chat shows a conversation's, each with its brief. */
export function subagentPublicTurns(process: SubagentProcess, running: boolean): PublicTurn[] {
  return process.turns.map((turn, i) => {
    const firstText = turn.events.find((event) => event.type === 'text');
    const open = running && i === process.turns.length - 1;
    return {
      index: i + 1,
      user: { text: turn.user.text, at: turn.user.at },
      assistant: {
        text: turn.assistantText,
        at: firstText?.type === 'text' ? firstText.at : null,
        ...(turn.interrupted ? { interrupted: true as const } : {}),
      },
      process: { status: 'available', open, parts: turn.parts, counts: turn.counts },
    };
  });
}

/** A command a subagent ran: in full, how it ended, and when it began (as the transcript says). */
export type SubagentRun = { command: string; ok: boolean; exitCode: number | null; at: string | null };

/**
 * The commands the conversation's Claude Code subagents ran from `from`
 * up to (not including) `to` (null: no end), oldest first: what a turn of
 * the main conversation had done for it while it went on — a background
 * one's commands land in whichever turn they ran during. Read from each
 * subagent's own transcript (claude-subagents.ts: the main transcript names
 * them, `<session>/subagents/agent-<id>.jsonl` holds them), its commands
 * and their ends as the conversation's (process/claude.ts: a failed one's
 * `Exit code N` at the head of its result). An undocumented format,
 * observed on Claude Code 2.1.329 (cli-version-alignment.md); a subagent
 * whose transcript can't be read adds nothing.
 */
export async function claudeSubagentRuns(mainFile: string, from: string | null, to: string | null): Promise<SubagentRun[]> {
  const start = from ? Date.parse(from) : Number.NEGATIVE_INFINITY;
  const end = to ? Date.parse(to) : Number.POSITIVE_INFINITY;
  const within = (at: string | null) => {
    const time = at ? Date.parse(at) : Number.NaN;
    return !Number.isNaN(time) && time >= start && time < end;
  };
  const agents = await listClaudeSubagents(mainFile).catch(() => []);
  const runs: SubagentRun[] = [];
  for (const agent of agents) {
    // Started after the window, or ended before it: none of its commands is in it.
    if (agent.startedAt && Date.parse(agent.startedAt) >= end) continue;
    if (agent.endedAt && Date.parse(agent.endedAt) < start) continue;
    const file = await locateClaudeSubagentFile(mainFile, agent.agentId);
    if (!file) continue;
    const read = await readTranscriptProcess(file, 'claude').catch(() => null);
    if (read?.status !== 'ok') continue;
    const whole = read.turns.length === 0 ? claudeWholeTurn(read.records) : null;
    for (const turn of whole ? [whole] : read.turns) {
      for (const event of turn.events) {
        if (event.type !== 'tool' || event.kind !== 'run' || event.status === 'running' || !within(event.at)) continue;
        const detail = claudeItemDetail(read.records, turn, event.id);
        runs.push({ command: detail?.input ?? event.label, ok: event.status === 'ok', exitCode: typeof detail?.exitCode === 'number' ? detail.exitCode : null, at: event.at });
      }
    }
  }
  return runs.sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
}
