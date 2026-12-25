// The subagents a session's active conversation delegated to — Claude's
// Agent-tool ones, Codex's native ones (GET /sessions/:id/subagents). The
// API reads them from the CLI's transcript (providers/*-subagents.ts); a
// runtime whose capabilities don't include `subagents` lists none.

export type SubagentStatus = 'running' | 'completed' | 'failed' | 'stopped';

// One subagent the CLI delegated to from this conversation, as its main
// transcript records it. The subagent's own messages live elsewhere and
// are only read on request.
export type SubagentSummary = {
  agentId: string;
  description: string;
  subagentType: string | null;
  background: boolean;
  status: SubagentStatus;
  startedAt: string | null;
  endedAt: string | null;
  // The CLI's own one-line summary from the ending notification, if any.
  summary: string | null;
  // The model it runs on, when the CLI records it (Codex does).
  model?: string | null;
};
