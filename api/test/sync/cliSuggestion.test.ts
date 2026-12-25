import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';

vi.mock('../../src/registry/index.js', () => ({ updateSession: vi.fn(async () => undefined) }));

const registry = await import('../../src/registry/index.js');
const { CLI_SUGGESTION_RECHECK_MS, CLI_SUGGESTION_SAMPLE_MS, CLI_SUGGESTION_WATCH_MS } = await import('../../src/config.js');
const { __resetCliSuggestionsForTests, refreshCliSuggestion } = await import('../../src/sync/cliSuggestion.js');

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/cli-suggestion');
const ANSI = readFileSync(path.join(FIXTURES, 'claude.suggestion.2.1.296.ansi.txt'), 'utf-8');
const SUGGESTION = 'Write sub.py with a function sub that subtracts two numbers';
// The same pane with the user's own text in the box (not dim).
const TYPED = ANSI.replace(`\x1b[2m${SUGGESTION}\x1b[0m`, 'my own draft');

function session(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 's1', tmuxName: 'hestia-s1', status: 'ready', turnPhase: 'idle', provider: 'claude', runtimeId: 'claude-code',
    pendingInteraction: null, clearPending: null, cliSuggestion: null,
    ...overrides,
  } as unknown as ManagedSession;
}

function ports(pane: string | null, { now = 0, recent = null as string | null, activity = null as number | null } = {}) {
  return { now: vi.fn(() => now), capture: vi.fn(async () => pane), recent: vi.fn(() => recent), activity: vi.fn(async () => activity) };
}

beforeEach(() => {
  __resetCliSuggestionsForTests();
  vi.mocked(registry.updateSession).mockClear();
});

describe('refreshCliSuggestion', () => {
  it('stores the suggestion read from an attribute capture of an idle Claude pane', async () => {
    const p = ports(ANSI);
    await refreshCliSuggestion(session(), p);
    expect(p.capture).toHaveBeenCalledWith('hestia-s1');
    expect(registry.updateSession).toHaveBeenCalledWith('s1', { cliSuggestion: SUGGESTION });
  });

  it('never stores typed text as a suggestion, and clears one that was typed over', async () => {
    await refreshCliSuggestion(session(), ports(TYPED));
    expect(registry.updateSession).not.toHaveBeenCalled();
    await refreshCliSuggestion(session({ cliSuggestion: SUGGESTION }), ports(TYPED, { now: CLI_SUGGESTION_SAMPLE_MS }));
    expect(registry.updateSession).toHaveBeenCalledWith('s1', { cliSuggestion: null });
  });

  it('writes nothing when it is unchanged', async () => {
    await refreshCliSuggestion(session({ cliSuggestion: SUGGESTION }), ports(ANSI));
    expect(registry.updateSession).not.toHaveBeenCalled();
  });

  it('clears it without reading the pane once the turn is not idle, or for a CLI without suggestions', async () => {
    for (const s of [
      session({ cliSuggestion: SUGGESTION, turnPhase: 'replying' }),
      session({ cliSuggestion: SUGGESTION, status: 'dead' }),
      session({ cliSuggestion: SUGGESTION, provider: 'codex', runtimeId: 'codex-cli' }),
    ]) {
      vi.mocked(registry.updateSession).mockClear();
      const p = ports(ANSI);
      await refreshCliSuggestion(s, p);
      expect(p.capture).not.toHaveBeenCalled();
      expect(registry.updateSession).toHaveBeenCalledWith('s1', { cliSuggestion: null });
    }
  });

  it('samples every few seconds right after the turn goes idle, then stops unless one is shown', async () => {
    const p = ports(TYPED);
    const at = async (now: number, s = session()) => { p.now.mockReturnValue(now); await refreshCliSuggestion(s, p); };
    await at(0);
    await at(CLI_SUGGESTION_SAMPLE_MS - 1);
    expect(p.capture).toHaveBeenCalledTimes(1);
    await at(CLI_SUGGESTION_SAMPLE_MS);
    expect(p.capture).toHaveBeenCalledTimes(2);
    await at(CLI_SUGGESTION_WATCH_MS + 10 * CLI_SUGGESTION_RECHECK_MS);
    expect(p.capture).toHaveBeenCalledTimes(2);
    await at(CLI_SUGGESTION_WATCH_MS + 10 * CLI_SUGGESTION_RECHECK_MS, session({ cliSuggestion: SUGGESTION }));
    expect(p.capture).toHaveBeenCalledTimes(3);
  });

  // Q-T1003: an idle session's recheck captured its pane every 10 s for good.
  it('does not capture again a pane that had no output since it was last captured', async () => {
    const start = 1_800_000_000_000;
    const p = ports(TYPED, { activity: start / 1000 - 5 });
    const at = async (now: number, s = session({ cliSuggestion: SUGGESTION })) => { p.now.mockReturnValue(now); await refreshCliSuggestion(s, p); };
    await at(start);
    expect(p.capture).toHaveBeenCalledTimes(1);
    await at(start + CLI_SUGGESTION_SAMPLE_MS);
    await at(start + CLI_SUGGESTION_WATCH_MS + CLI_SUGGESTION_RECHECK_MS);
    expect(p.capture).toHaveBeenCalledTimes(1);
    // Output since: read again.
    p.activity.mockResolvedValue(start / 1000 + 70);
    await at(start + CLI_SUGGESTION_WATCH_MS + 2 * CLI_SUGGESTION_RECHECK_MS);
    expect(p.capture).toHaveBeenCalledTimes(2);
    expect(registry.updateSession).toHaveBeenLastCalledWith('s1', { cliSuggestion: null });
  });

  it('captures again when the output came in the same second as the capture, or its time is not known', async () => {
    const start = 1_800_000_000_500;
    const p = ports(TYPED, { activity: Math.floor(start / 1000) });
    const at = async (now: number) => { p.now.mockReturnValue(now); await refreshCliSuggestion(session(), p); };
    await at(start);
    await at(start + CLI_SUGGESTION_SAMPLE_MS);
    expect(p.capture).toHaveBeenCalledTimes(2);
    p.activity.mockResolvedValue(null);
    await at(start + 2 * CLI_SUGGESTION_SAMPLE_MS);
    await at(start + 3 * CLI_SUGGESTION_SAMPLE_MS);
    expect(p.capture).toHaveBeenCalledTimes(4);
  });

  it("reuses an open terminal view's fresh capture instead of capturing again", async () => {
    const history = `${'old line\n'.repeat(500)}${ANSI}`;
    const p = ports(null, { recent: history });
    await refreshCliSuggestion(session(), p);
    expect(p.capture).not.toHaveBeenCalled();
    expect(registry.updateSession).toHaveBeenCalledWith('s1', { cliSuggestion: SUGGESTION });
  });

  it('offers nothing while the pane is busy', async () => {
    const busy = ANSI.replace('auto mode on', 'auto mode on · esc to interrupt');
    await refreshCliSuggestion(session(), ports(busy));
    expect(registry.updateSession).not.toHaveBeenCalled();
  });
});
