import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentHookReading, agentStateOfSession } from '../../src/agent-state/index.js';
import { lifecycleLine } from '../../src/cli-events/claude-hook.js';
import { claudeLifecycleEvent } from '../../src/cli-events/claude.js';
import type { CliLifecycleEvent } from '../../src/cli-events/types.js';
import { observePane } from '../../src/polling/replying-turn.js';
import { agyAdapter } from '../../src/providers/agy.js';
import type { ManagedSession, PaneActivity } from '../../src/records/types.js';

// Each CLI's real output, through its own adapter, into the one set: Claude Code's hook input (2.1.322), Agy's
// screen (1.5.3, the fallback), and Codex — no hook and no screen reader —
// by its turn alone. Rerun when a CLI's version changes
// (docs/reference/cli-version-alignment.md).

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');
const NOW = Date.parse('2026-11-15T08:00:00Z');

type Fixture = { inputs: Record<string, unknown>[] };

/** Claude's hook lines for a fixture's inputs, one second apart, as Hestia's events. */
async function claudeEvents(name: string): Promise<CliLifecycleEvent[]> {
  const { inputs } = JSON.parse(await readFile(path.join(FIXTURES, 'cli-events', name), 'utf8')) as Fixture;
  return inputs
    .map((input, i) => lifecycleLine(input, new Date(NOW - 60_000 + i * 1000).toISOString())?.line ?? null)
    .map((line) => (line ? claudeLifecycleEvent(line) : null))
    .filter((event): event is CliLifecycleEvent => !!event);
}

const agyPane = async (name: string) => readFile(path.join(FIXTURES, 'launch-screens', 'agy', name), 'utf8');

function record(over: Partial<ManagedSession>): ManagedSession {
  return {
    id: 's1', status: 'ready', provider: 'claude', runtimeId: 'claude-code', turnPhase: 'idle', clearPending: null,
    stuckSince: null, paneActivity: 'unknown', startupPrompt: null, pendingInteraction: null, backgroundAgents: 0,
    backgroundTurn: false, turnEndedBy: null, conversations: [], activeConversationId: null,
    lastUserMessageAt: new Date(NOW - 60_000).toISOString(), agentHook: null,
    ...over,
  } as unknown as ManagedSession;
}

describe('Claude Code: its hook (real 2.1.322 input)', () => {
  it('mid-turn is working, after the Stop it is done', async () => {
    const events = await claudeEvents('claude.turn.2.1.322.json');
    const start = events.filter((event) => event.kind === 'turn_started');
    expect(agentStateOfSession(record({ turnPhase: 'replying', agentHook: agentHookReading(start) }), NOW)).toEqual({ state: 'working', source: 'hook' });
    const ended = events.filter((event) => event.kind !== 'session_ended');
    expect(agentStateOfSession(record({ agentHook: agentHookReading(ended) }), NOW)).toEqual({ state: 'done', source: 'hook' });
  });

  it('after a /clear, the new session has run no turn: idle', async () => {
    const events = await claudeEvents('claude.clear.2.1.322.json');
    expect(agentStateOfSession(record({ agentHook: agentHookReading(events) }), NOW)).toEqual({ state: 'idle', source: 'hook' });
  });
});

describe('Agy: its screen, as the fallback (real 1.5.3 panes)', () => {
  const agy = (paneActivity: PaneActivity) => record({ provider: 'gemini', runtimeId: 'agy', turnPhase: 'replying', paneActivity });

  it('streaming is working, at its prompt after a reply is done, both said to be from the screen', async () => {
    expect(agentStateOfSession(agy(observePane(agyAdapter, await agyPane('unknown.1.5.3-busy-streaming.txt'))), NOW)).toEqual({ state: 'working', source: 'screen' });
    expect(agentStateOfSession(agy(observePane(agyAdapter, await agyPane('input_ready.1.5.3-after-reply.txt'))), NOW)).toEqual({ state: 'done', source: 'screen' });
  });

  it('a panel over its prompt shows neither: unknown', async () => {
    expect(agentStateOfSession(agy(observePane(agyAdapter, await agyPane('unknown.1.5.3-usage-panel.txt'))), NOW)).toEqual({ state: 'unknown', source: 'screen' });
  });
});

describe('Codex: no hook yet, its screen not read', () => {
  it('a turn the send opened is working; over by its transcript, done', () => {
    expect(agentStateOfSession(record({ provider: 'codex', runtimeId: 'codex-cli', turnPhase: 'replying' }), NOW)).toEqual({ state: 'working', source: 'app' });
    expect(agentStateOfSession(record({ provider: 'codex', runtimeId: 'codex-cli', turnEndedBy: 'transcript' }), NOW)).toEqual({ state: 'done', source: 'transcript' });
  });
});
