import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IdentityObservation, RuntimeDriver } from '../../src/runtimes/types.js';
import type { ConversationSegment, ManagedSession } from '../../src/records/types.js';

const tmux = {
  runtimePid: vi.fn(async (..._args: unknown[]): Promise<number | null> => 4242),
  readScreen: vi.fn(async (..._args: unknown[]) => ''),
  sendKey: vi.fn(async (..._args: unknown[]) => {}),
};
vi.mock('../../src/multiplexer/index.js', () => ({
  runtimePid: (...args: unknown[]) => tmux.runtimePid(...args),
  readScreen: (...args: unknown[]) => tmux.readScreen(...args),
  sendKey: (...args: unknown[]) => tmux.sendKey(...args),
}));
const requestRuntimeExit = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../../src/sync/exit.js', () => ({ requestRuntimeExit: (...args: unknown[]) => requestRuntimeExit(...args) }));

const {
  settleResumedIdentity, RESUME_CONFLICT_MESSAGE, RESUME_MISMATCH_MESSAGE, RESUME_STARTUP_PROMPT_MESSAGE, RESUME_UNCONFIRMED_MESSAGE,
} = await import('../../src/sync/resumeIdentity.js');
const { codexCliRuntime } = await import('../../src/runtimes/codex-cli.js');
const { claudeCodeRuntime } = await import('../../src/runtimes/claude-code.js');
const { agyRuntime } = await import('../../src/runtimes/agy.js');
const { RESUME_IDENTITY_TIMEOUT_MS } = await import('../../src/config.js');
const { t } = await import('../../src/i18n/index.js');

const SID = '01a10a0a-577d-78f0-b390-d594bfdf9eac';
const OTHER = '01a10a04-6d0c-7e82-8678-5bd980cdb65b';
const DISPATCHED = '2026-10-05T03:00:00.000Z';
const SOON = Date.parse(DISPATCHED) + 2_000;
const CONFLICT = [
  '• DAEMON-OK',
  '  🔒  This conversation is open in another app                    r to retry',
  '      Close it there and press R to continue here.',
  '   r retry   f fork   esc/ctrl+c/q exit   ctrl+t transcript',
].join('\n');

const session = { id: 's1', tmuxName: 'hestia-s1' } as ManagedSession;
const conversation = {
  id: 'c1', providerSessionId: SID, startedAt: '2026-10-01T00:00:00.000Z',
  launchProfile: { id: 'native:codex', provider: 'codex', runtimeId: 'codex-cli', source: 'native', home: '/h/.codex', delegate: { kind: 'native', executable: 'codex' } },
} as ConversationSegment;

function codexObserving(observation: IdentityObservation): RuntimeDriver {
  return { ...codexCliRuntime, identity: { kind: 'observed_after_start', observe: async () => observation } };
}
const holding = (id: string): IdentityObservation => ({ status: 'resolved', providerSessionId: id, evidence: 'process_thread_lock' });
const holdingNone: IdentityObservation = { status: 'unobservable', reason: 'holds 0 thread locks (need exactly 1)' };

beforeEach(() => {
  vi.clearAllMocks();
  tmux.runtimePid.mockResolvedValue(4242);
  tmux.readScreen.mockResolvedValue('');
});

describe('settleResumedIdentity', () => {
  it('confirms a runtime whose id is pinned on the command line without looking', async () => {
    const verdict = await settleResumedIdentity({ session, runtime: claudeCodeRuntime, conversation, dispatchedAt: DISPATCHED, now: SOON });
    expect(verdict).toEqual({ verdict: 'confirmed' });
    expect(tmux.runtimePid).not.toHaveBeenCalled();
  });

  it('confirms once the CLI holds exactly the resumed conversation', async () => {
    const verdict = await settleResumedIdentity({ session, runtime: codexObserving(holding(SID.toUpperCase())), conversation, dispatchedAt: DISPATCHED, now: SOON });
    expect(verdict).toEqual({ verdict: 'confirmed' });
    expect(requestRuntimeExit).not.toHaveBeenCalled();
  });

  it('exits a CLI holding another conversation', async () => {
    const verdict = await settleResumedIdentity({ session, runtime: codexObserving(holding(OTHER)), conversation, dispatchedAt: DISPATCHED, now: SOON });
    expect(verdict).toEqual({ verdict: 'failed', message: t(RESUME_MISMATCH_MESSAGE) });
    expect(requestRuntimeExit).toHaveBeenCalledWith('hestia-s1', expect.anything(), 'idle');
  });

  it('leaves the "open in another app" screen with its own key, never typing into it', async () => {
    tmux.readScreen.mockResolvedValue(CONFLICT);
    const verdict = await settleResumedIdentity({ session, runtime: codexObserving(holdingNone), conversation, dispatchedAt: DISPATCHED, now: SOON });
    expect(verdict).toEqual({ verdict: 'failed', message: t(RESUME_CONFLICT_MESSAGE) });
    expect(tmux.sendKey).toHaveBeenCalledWith('hestia-s1', 'Escape');
    expect(requestRuntimeExit).not.toHaveBeenCalled();
  });

  it('keeps waiting while the lock is not visible yet', async () => {
    const verdict = await settleResumedIdentity({ session, runtime: codexObserving({ status: 'pending', reason: 'x' }), conversation, dispatchedAt: DISPATCHED, now: SOON });
    expect(verdict).toEqual({ verdict: 'waiting', message: null });
    expect(tmux.sendKey).not.toHaveBeenCalled();
    expect(requestRuntimeExit).not.toHaveBeenCalled();
  });

  it('waits on a start-up prompt however long it takes, telling the user to answer it', async () => {
    tmux.readScreen.mockResolvedValue('Trust this folder? Codex can read, edit, and run files here\n› 1. Trust and continue\n  2. Quit\n  enter continue · esc quit');
    const late = Date.parse(DISPATCHED) + RESUME_IDENTITY_TIMEOUT_MS * 3;
    const verdict = await settleResumedIdentity({ session, runtime: codexObserving(holdingNone), conversation, dispatchedAt: DISPATCHED, now: late });
    expect(verdict).toEqual({ verdict: 'waiting', message: t(RESUME_STARTUP_PROMPT_MESSAGE) });
  });

  it('gives up and exits the CLI once the identity stays unconfirmed past the timeout', async () => {
    const late = Date.parse(DISPATCHED) + RESUME_IDENTITY_TIMEOUT_MS;
    const verdict = await settleResumedIdentity({ session, runtime: codexObserving(holdingNone), conversation, dispatchedAt: DISPATCHED, now: late });
    expect(verdict).toEqual({ verdict: 'failed', message: t(RESUME_UNCONFIRMED_MESSAGE) });
    expect(requestRuntimeExit).toHaveBeenCalledTimes(1);
  });

  it('looks at the pane even when the CLI process is not found yet', async () => {
    tmux.runtimePid.mockResolvedValue(null);
    tmux.readScreen.mockResolvedValue(CONFLICT);
    const verdict = await settleResumedIdentity({ session, runtime: codexObserving(holding(SID)), conversation, dispatchedAt: DISPATCHED, now: SOON });
    expect(verdict.verdict).toBe('failed');
  });

  describe('through Codex\'s daemon (a conversation moved in from outside)', () => {
    const daemonConversation = { ...conversation, launchProfile: { ...conversation.launchProfile!, attach: 'daemon' as const } } as ConversationSegment;
    const FIXTURES = new URL('../fixtures/', import.meta.url);
    const ready = readFileSync(new URL('outside-panes/codex.idle-empty.0.163.0.txt', FIXTURES), 'utf8');
    const menu = readFileSync(new URL('launch-screens/codex/update_prompt+skip.0.163.0.txt', FIXTURES), 'utf8');

    it('skips the update menu with its own key, and waits rather than trusting the daemon\'s lock', async () => {
      const observe = vi.fn(async () => holding(SID));
      const runtime = { ...codexCliRuntime, identity: { kind: 'observed_after_start' as const, observe } };
      tmux.readScreen.mockResolvedValue(menu);
      expect(await settleResumedIdentity({ session, runtime, conversation: daemonConversation, dispatchedAt: DISPATCHED, now: SOON })).toEqual({ verdict: 'waiting', message: null });
      expect(tmux.sendKey).toHaveBeenCalledWith('hestia-s1', 'Escape');
      tmux.readScreen.mockResolvedValue('still starting');
      expect(await settleResumedIdentity({ session, runtime, conversation: daemonConversation, dispatchedAt: DISPATCHED, now: SOON })).toEqual({ verdict: 'waiting', message: null });
      expect(observe).not.toHaveBeenCalled();
      tmux.readScreen.mockResolvedValue(ready);
      expect(await settleResumedIdentity({ session, runtime, conversation: daemonConversation, dispatchedAt: DISPATCHED, now: SOON })).toEqual({ verdict: 'confirmed' });
      expect(observe).toHaveBeenCalledWith(expect.objectContaining({ expected: SID }));
    });

    it('gives up after the timeout when the CLI never reaches its input box', async () => {
      tmux.readScreen.mockResolvedValue('still starting');
      const verdict = await settleResumedIdentity({ session, runtime: codexObserving(holding(SID)), conversation: daemonConversation, dispatchedAt: DISPATCHED, now: Date.parse(DISPATCHED) + RESUME_IDENTITY_TIMEOUT_MS });
      expect(verdict).toEqual({ verdict: 'failed', message: t(RESUME_UNCONFIRMED_MESSAGE) });
    });

    it('leaves an ordinary resume as it was: no screen check first', async () => {
      tmux.readScreen.mockResolvedValue(menu);
      expect(await settleResumedIdentity({ session, runtime: codexObserving(holding(SID)), conversation, dispatchedAt: DISPATCHED, now: SOON })).toEqual({ verdict: 'confirmed' });
      expect(tmux.sendKey).not.toHaveBeenCalled();
    });
  });

  describe('Agy, holding the resumed conversation behind its trust prompt (1.5.3)', () => {
    const FIXTURES = new URL('../fixtures/launch-screens/agy/', import.meta.url);
    const trust = readFileSync(new URL('workspace_trust+trust.1.5.3.txt', FIXTURES), 'utf8');
    const box = readFileSync(new URL('input_ready.1.5.3-resumed.txt', FIXTURES), 'utf8');
    const agyHolding = (observation: IdentityObservation): RuntimeDriver => ({
      ...agyRuntime, identity: { kind: 'observed_after_start', observe: async () => observation, holdsBeforeLaunchScreens: true },
    });

    it('does not count while the trust prompt is up, and does once Agy is at its box', async () => {
      tmux.readScreen.mockResolvedValue(trust);
      const waiting = await settleResumedIdentity({ session, runtime: agyHolding(holding(SID)), conversation, dispatchedAt: DISPATCHED, now: SOON });
      expect(waiting.verdict).toBe('waiting');
      tmux.readScreen.mockResolvedValue(box);
      expect(await settleResumedIdentity({ session, runtime: agyHolding(holding(SID)), conversation, dispatchedAt: DISPATCHED, now: SOON })).toEqual({ verdict: 'confirmed' });
    });

    it('leaves when Agy came up on another conversation', async () => {
      tmux.readScreen.mockResolvedValue(box);
      expect(await settleResumedIdentity({ session, runtime: agyHolding(holding(OTHER)), conversation, dispatchedAt: DISPATCHED, now: SOON }))
        .toEqual({ verdict: 'failed', message: t(RESUME_MISMATCH_MESSAGE) });
    });

    it('is what the real driver declares', () => {
      expect(agyRuntime.identity).toMatchObject({ kind: 'observed_after_start', holdsBeforeLaunchScreens: true });
      expect(agyRuntime.resume).toEqual({ kind: 'in_place' });
      expect(agyRuntime.buildResume!(SID, '/w')).toEqual({ argv: ['agy', `--conversation=${SID}`], providerSessionId: SID });
    });
  });
});
