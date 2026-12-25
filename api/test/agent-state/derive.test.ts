import { describe, expect, it } from 'vitest';
import { deriveAgentState, FIRST_LOOK_MS, type AgentStateInput } from '../../src/agent-state/index.js';
import { agentHookReading } from '../../src/agent-state/hook.js';
import type { CliLifecycleEvent } from '../../src/cli-events/types.js';

// The agent state's rules: one set for every
// CLI, each state with where it was read from, the screen only as a marked
// fallback and 'unknown' when nothing tells.

const NOW = Date.parse('2026-11-15T08:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const turn = { index: 0, user: { text: 'hi', at: ago(60_000) }, assistant: { text: 'hello', at: ago(50_000) } };

function session(over: Partial<AgentStateInput> = {}): AgentStateInput {
  return {
    status: 'ready', provider: 'claude', turnPhase: 'idle', clearPending: null, stuckSince: null, paneActivity: 'unknown',
    startupPrompt: null, pendingInteraction: null, backgroundAgents: 0, backgroundTurn: false, turnEndedBy: null,
    conversations: [], activeConversationId: null, lastUserMessageAt: null, agentHook: null,
    ...over,
  } as AgentStateInput;
}

const read = (over: Partial<AgentStateInput>, screenReadable = false) => deriveAgentState(session(over), { screenReadable, now: NOW });

describe('no CLI running: no agent state (the activity says why)', () => {
  it.each([
    ['ended', { status: 'dead' as const }],
    ['not started', { status: 'idle' as const }],
    ['starting', { status: 'launching' as const }],
    ['a /clear', { clearPending: { phase: 'clearing' } as never }],
    ['a terminal session (no CLI)', { provider: null }],
  ])('%s', (_name, over) => {
    expect(read(over)).toBeNull();
  });
});

describe('waiting for you', () => {
  it('a prompt read from the transcript, or from the screen (said so)', () => {
    const prompt = (toolUseId: string) => ({ kind: 'tool_permission', toolUseId, toolName: 'Bash', input: null, detectedAt: ago(1000) }) as never;
    expect(read({ turnPhase: 'awaiting_approval', pendingInteraction: prompt('toolu_01') })).toEqual({ state: 'waiting_for_you', source: 'transcript' });
    expect(read({ turnPhase: 'awaiting_approval', pendingInteraction: prompt('pane:abc') })).toEqual({ state: 'waiting_for_you', source: 'screen' });
  });

  it('a launch screen, over anything the hook says', () => {
    const startupPrompt = { kind: 'workspace_trust', detectedAt: ago(1000) } as never;
    expect(read({ startupPrompt, agentHook: { turn: 'open', at: ago(1000) } })).toEqual({ state: 'waiting_for_you', source: 'screen' });
  });
});

describe('with the CLI\'s hook', () => {
  const hook = (turnState: 'open' | 'ended' | 'failed' | 'none') => ({ agentHook: { turn: turnState, at: ago(1000) } });

  it('a turn going, ended, failed, or none since the CLI began', () => {
    expect(read({ ...hook('open'), turnPhase: 'replying' })).toEqual({ state: 'working', source: 'hook' });
    expect(read(hook('ended'))).toEqual({ state: 'done', source: 'hook' });
    expect(read(hook('failed'))).toEqual({ state: 'stuck', source: 'hook' });
    expect(read(hook('none'))).toEqual({ state: 'idle', source: 'hook' });
  });

  it('the CLI\'s own turn while the app\'s is over is working', () => {
    expect(read({ ...hook('open'), turnPhase: 'idle' })).toEqual({ state: 'working', source: 'hook' });
  });

  it('just sent, before the hook told the start: working, by the send', () => {
    expect(read({ ...hook('ended'), turnPhase: 'replying' })).toEqual({ state: 'working', source: 'app' });
  });

  it('never asks the screen', () => {
    expect(read({ ...hook('open'), turnPhase: 'replying', paneActivity: 'idle' }, true)).toEqual({ state: 'working', source: 'hook' });
  });
});

describe('without a hook', () => {
  it('a CLI whose screen isn\'t read: the turn the send opened is working until something ends it', () => {
    expect(read({ provider: 'codex', turnPhase: 'replying', lastUserMessageAt: ago(60_000) })).toEqual({ state: 'working', source: 'app' });
  });

  it('the screen as the fallback, said so: busy is working, resting is done', () => {
    expect(read({ provider: 'gemini', turnPhase: 'replying', paneActivity: 'busy' }, true)).toEqual({ state: 'working', source: 'screen' });
    expect(read({ provider: 'gemini', turnPhase: 'replying', paneActivity: 'idle' }, true)).toEqual({ state: 'done', source: 'screen' });
  });

  it('a screen that shows neither is unknown — not a guess — but for the first look after a send', () => {
    expect(read({ provider: 'gemini', turnPhase: 'replying', lastUserMessageAt: ago(60_000) }, true)).toEqual({ state: 'unknown', source: 'screen' });
    expect(read({ provider: 'gemini', turnPhase: 'replying', lastUserMessageAt: null }, true)).toEqual({ state: 'unknown', source: 'screen' });
    expect(read({ provider: 'gemini', turnPhase: 'replying', lastUserMessageAt: ago(FIRST_LOOK_MS - 1000) }, true)).toEqual({ state: 'working', source: 'app' });
  });

  it('a turn over: done by what ended it; stopped is idle', () => {
    expect(read({ provider: 'codex', turnEndedBy: 'transcript' })).toEqual({ state: 'done', source: 'transcript' });
    expect(read({ provider: 'codex', turnEndedBy: 'quiescence' })).toEqual({ state: 'done', source: 'transcript' });
    expect(read({ provider: 'gemini', turnEndedBy: 'pane' })).toEqual({ state: 'done', source: 'screen' });
    expect(read({ provider: 'codex', turnEndedBy: 'stop' })).toEqual({ state: 'idle', source: 'app' });
  });

  it('a record from before the end was kept: done when it has turns, idle when none', () => {
    const conversation = (turns: unknown[]) => ({ conversations: [{ id: 'c1', turns }] as never, activeConversationId: 'c1' });
    expect(read({ provider: 'codex', ...conversation([turn]) })).toEqual({ state: 'done', source: 'transcript' });
    expect(read({ provider: 'codex', ...conversation([]) })).toEqual({ state: 'idle', source: 'app' });
  });
});

describe('across every CLI', () => {
  it('a turn over with the CLI\'s background work still going is working', () => {
    expect(read({ backgroundAgents: 2, agentHook: { turn: 'ended', at: ago(1000) } })).toEqual({ state: 'working', source: 'transcript' });
    expect(read({ provider: 'codex', backgroundTurn: true })).toEqual({ state: 'working', source: 'transcript' });
  });

  it('no progress for a long while is stuck', () => {
    expect(read({ provider: 'codex', turnPhase: 'replying', stuckSince: ago(1000) })).toEqual({ state: 'stuck', source: 'transcript' });
  });

  it('only ever says one of the set', () => {
    const states = new Set<string>();
    for (const provider of ['claude', 'codex', 'gemini'] as const) {
      for (const turnPhase of ['idle', 'replying', 'awaiting_approval'] as const) {
        for (const paneActivity of ['busy', 'idle', 'unknown'] as const) {
          for (const screenReadable of [true, false]) {
            const reading = read({ provider, turnPhase, paneActivity, pendingInteraction: { toolUseId: 'x' } as never }, screenReadable);
            states.add(reading!.state);
          }
        }
      }
    }
    expect([...states].every((state) => ['working', 'waiting_for_you', 'stuck', 'done', 'idle', 'unknown'].includes(state))).toBe(true);
  });
});

describe('the hook\'s reading', () => {
  const event = (kind: CliLifecycleEvent['kind'], second: number): CliLifecycleEvent => ({
    kind, at: new Date(NOW + second * 1000).toISOString(), promptId: null, continued: false, reply: null, backgroundTasks: 0,
  });

  it('the last thing it told: a start, an end, a failure; a session start after them is none', () => {
    expect(agentHookReading([])).toBeNull();
    expect(agentHookReading([event('session_started', 0)])?.turn).toBe('none');
    expect(agentHookReading([event('session_started', 0), event('turn_started', 1)])?.turn).toBe('open');
    expect(agentHookReading([event('turn_started', 1), event('turn_ended', 2)])?.turn).toBe('ended');
    expect(agentHookReading([event('turn_started', 1), event('turn_failed', 2)])?.turn).toBe('failed');
    expect(agentHookReading([event('turn_started', 1), event('turn_ended', 2), event('session_started', 3)])?.turn).toBe('none');
  });

  it('a permission request and the session\'s end say nothing of the turn', () => {
    expect(agentHookReading([event('turn_started', 1), event('awaiting_permission', 2)])?.turn).toBe('open');
    expect(agentHookReading([event('turn_started', 1), event('turn_ended', 2), event('session_ended', 3)])?.turn).toBe('ended');
  });
});
