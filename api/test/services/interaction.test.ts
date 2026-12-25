import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';
import { readClaudeInteraction } from '../../src/providers/claude-interaction.js';
import { interactionId } from '../../src/sync/interaction.js';

// services/interaction.ts: one answer at a time per session, at the pane.

vi.mock('../../src/multiplexer/index.js', () => ({
  sendKey: vi.fn(async () => {}),
  typeText: vi.fn(async () => {}),
  readScreen: vi.fn(async () => ''),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'C-c'],
}));
vi.mock('../../src/sync/pendingInteraction.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../src/sync/pendingInteraction.js')>()), refreshPendingInteraction: vi.fn(async () => {}) }));
vi.mock('../../src/sync/tracker.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../src/sync/tracker.js')>()), noteControlKey: vi.fn() }));
vi.mock('../../src/registry/index.js', () => ({ getSession: vi.fn() }));

const registry = await import('../../src/registry/index.js');
const multiplexer = await import('../../src/multiplexer/index.js');
const { answerSessionInteraction, sessionWithActiveConversation } = await import('../../src/services/interaction.js');

const prompt = readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'interaction-prompts', 'claude.q-single.2.1.284.txt'), 'utf8');
const promptId = interactionId(readClaudeInteraction(prompt)!.screen);

const session = {
  id: 'sess-1', tmuxName: 'hestia-sess-1', provider: 'claude', runtimeId: 'claude-code', status: 'ready', turnPhase: 'awaiting_approval',
  activeConversationId: 'c1',
  conversations: [{ id: 'c1', provider: 'claude', runtimeId: 'claude-code', launchProfile: null, turns: [] }],
} as unknown as ManagedSession;

afterEach(() => vi.resetAllMocks());

describe('answerSessionInteraction', () => {
  it('refuses a second answer while the first is still at the pane, then takes the next one', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(session);
    let release!: (screen: string) => void;
    vi.mocked(multiplexer.readScreen)
      .mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve; }))
      .mockResolvedValue(prompt);
    const first = answerSessionInteraction('sess-1', { promptId, option: 1 });
    await vi.waitFor(() => expect(multiplexer.readScreen).toHaveBeenCalled());
    expect(await answerSessionInteraction('sess-1', { promptId, option: 1 })).toEqual({ kind: 'unavailable' });
    release(prompt);
    expect(await first).toMatchObject({ kind: 'done', outcome: 'answered' });
    vi.mocked(multiplexer.readScreen).mockResolvedValue(prompt);
    expect(await answerSessionInteraction('sess-1', { promptId, option: 1 })).toMatchObject({ kind: 'done' });
  });

  it('finds nothing to answer without the session or its active conversation', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(undefined);
    expect(await answerSessionInteraction('gone', { promptId, option: 1 })).toEqual({ kind: 'not_found' });
    vi.mocked(registry.getSession).mockResolvedValue({ ...session, activeConversationId: 'other' } as ManagedSession);
    expect(await sessionWithActiveConversation('sess-1')).toBeNull();
  });
});
