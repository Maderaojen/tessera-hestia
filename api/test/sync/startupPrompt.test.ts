import { beforeEach, describe, expect, it, vi } from 'vitest';

const readScreen = vi.fn<(target: string) => Promise<string>>();
const sendKey = vi.fn<(target: string, key: string) => Promise<void>>(async () => {});
vi.mock('../../src/multiplexer/index.js', () => ({
  readScreen: (target: string) => readScreen(target),
  sendKey: (target: string, key: string) => sendKey(target, key),
}));
const updateSession = vi.fn(async () => undefined);
vi.mock('../../src/registry/index.js', () => ({ updateSession: (...args: unknown[]) => updateSession(...(args as [])) }));

const { agyRuntime } = await import('../../src/runtimes/agy.js');
const { answerStartupPrompt, refreshStartupPrompt, startupPromptPossible } = await import('../../src/sync/startupPrompt.js');

// Agy 1.2.10's prompt (test/fixtures/launch-screens/agy/workspace_trust+trust.1.2.10.txt).
// How each runtime's screens are read is tested in runtimes-launch-screen.test.ts.
const trustPrompt = (selected: 'trust' | 'decline') => [
  'Accessing workspace:',
  '/tmp/agytrust.wTp3',
  'Do you trust the contents of this project?',
  'Antigravity CLI requires permission to read, edit, and execute files here.',
  selected === 'trust' ? '> Yes, I trust this folder' : '  Yes, I trust this folder',
  selected === 'decline' ? '> No, exit' : '  No, exit',
  '  ↑/↓ Navigate · enter Confirm',
].join('\n');
const inputBox = '> \n──────\n? for shortcuts                accept-edits · Gemini 3.8 Flash';

beforeEach(() => {
  readScreen.mockReset();
  sendKey.mockClear();
  updateSession.mockClear();
});

describe('answerStartupPrompt', () => {
  it('confirms at once when the wanted option is already selected', async () => {
    readScreen.mockResolvedValueOnce(trustPrompt('trust'));
    expect(await answerStartupPrompt('t', agyRuntime, 'workspace_trust', 'trust')).toBe('answered');
    expect(sendKey.mock.calls).toEqual([['t', 'Enter']]);
  });

  it('moves, re-reads, and confirms only once the wanted option is under the cursor', async () => {
    readScreen.mockResolvedValueOnce(trustPrompt('trust')).mockResolvedValueOnce(trustPrompt('decline'));
    expect(await answerStartupPrompt('t', agyRuntime, 'workspace_trust', 'decline')).toBe('answered');
    expect(sendKey.mock.calls).toEqual([['t', 'Down'], ['t', 'Enter']]);
  });

  it('never presses Enter when the selection cannot be confirmed', async () => {
    readScreen.mockResolvedValue(trustPrompt('trust')); // the cursor never moves
    expect(await answerStartupPrompt('t', agyRuntime, 'workspace_trust', 'decline')).toBe('unsure');
    expect(sendKey.mock.calls.every(([, key]) => key !== 'Enter')).toBe(true);

    sendKey.mockClear();
    readScreen.mockResolvedValue(trustPrompt('trust').replace('> Yes', '  Yes'));
    expect(await answerStartupPrompt('t', agyRuntime, 'workspace_trust', 'trust')).toBe('unsure');
    expect(sendKey).not.toHaveBeenCalled();
  });

  it('reports a prompt that is not on screen without sending anything', async () => {
    readScreen.mockResolvedValueOnce(inputBox);
    expect(await answerStartupPrompt('t', agyRuntime, 'workspace_trust', 'trust')).toBe('not_shown');
    expect(sendKey).not.toHaveBeenCalled();
  });
});

describe('refreshStartupPrompt / startupPromptPossible', () => {
  const session = { id: 's', tmuxName: 't', status: 'ready', clearPending: null, startupPrompt: null } as never;
  const pendingTranscript = { transcript: { state: 'pending' } } as never;
  const resolvedTranscript = { transcript: { state: 'resolved' } } as never;

  it('only looks while a prompt can still be on screen', () => {
    expect(startupPromptPossible(session, pendingTranscript, agyRuntime)).toBe(true);
    expect(startupPromptPossible(session, resolvedTranscript, agyRuntime)).toBe(false);
    expect(startupPromptPossible({ ...(session as object), startupPrompt: { kind: 'workspace_trust', detectedAt: 'x' } } as never, resolvedTranscript, agyRuntime)).toBe(true);
    expect(startupPromptPossible(session, pendingTranscript, { ...agyRuntime, launchScreens: undefined })).toBe(false);
    // A continued conversation has its transcript already: it is this start of its CLI that counts.
    expect(startupPromptPossible({ ...(session as object), inputBoxUnseen: true, providerLaunchedAt: '2026-12-25T00:00:00Z' } as never, resolvedTranscript, agyRuntime)).toBe(true);
  });

  it('records the prompt when it appears and clears it once it is gone, writing only on change', async () => {
    readScreen.mockResolvedValueOnce(trustPrompt('trust'));
    expect(await refreshStartupPrompt(session, agyRuntime)).toMatchObject({ kind: 'workspace_trust', selected: 'trust' });
    expect(updateSession).toHaveBeenCalledWith('s', { startupPrompt: { kind: 'workspace_trust', screenId: 'agy.workspace_trust', detectedAt: expect.any(String) } });

    updateSession.mockClear();
    const recorded = { ...(session as object), startupPrompt: { kind: 'workspace_trust', screenId: 'agy.workspace_trust', detectedAt: 'x' } } as never;
    readScreen.mockResolvedValueOnce(trustPrompt('trust'));
    await refreshStartupPrompt(recorded, agyRuntime);
    expect(updateSession).not.toHaveBeenCalled();

    readScreen.mockResolvedValueOnce(inputBox);
    expect(await refreshStartupPrompt(recorded, agyRuntime)).toBeNull();
    expect(updateSession).toHaveBeenCalledWith('s', { startupPrompt: null });
  });
});

describe('startupPromptPossible for Codex', async () => {
  const { codexCliRuntime } = await import('../../src/runtimes/codex-cli.js');

  it('is only looked for while the conversation has no transcript yet', () => {
    const session = { status: 'ready', clearPending: null, startupPrompt: null } as never;
    expect(startupPromptPossible(session, { transcript: { state: 'pending' } } as never, codexCliRuntime)).toBe(true);
    expect(startupPromptPossible(session, { transcript: { state: 'resolved' } } as never, codexCliRuntime)).toBe(false);
  });
});

describe('any launch screen that blocks input is recorded (ADR 0046)', async () => {
  const { readFileSync } = await import('node:fs');
  const path = await import('node:path');
  const { codexCliRuntime } = await import('../../src/runtimes/codex-cli.js');
  const { recordedScreenChoices } = await import('../../src/runtimes/launch-screen.js');
  const capture = (name: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'launch-screens', 'codex', name), 'utf8');
  const session = { id: 's', tmuxName: 't', status: 'ready', clearPending: null, startupPrompt: null } as never;

  it('records Codex\'s update menu with Skip as the one answer, and its sign-in with none', async () => {
    readScreen.mockResolvedValueOnce(capture('update_prompt+update.0.163.0.txt'));
    expect(await refreshStartupPrompt(session, codexCliRuntime)).toMatchObject({ kind: 'update_prompt', id: 'codex.update_prompt' });
    expect(updateSession).toHaveBeenCalledWith('s', { startupPrompt: { kind: 'update_prompt', screenId: 'codex.update_prompt', detectedAt: expect.any(String) } });
    expect(recordedScreenChoices(codexCliRuntime, { kind: 'update_prompt', screenId: 'codex.update_prompt' })).toEqual(['skip']);

    updateSession.mockClear();
    readScreen.mockResolvedValueOnce(capture('sign_in.0.163.0.txt'));
    expect(await refreshStartupPrompt(session, codexCliRuntime)).toMatchObject({ kind: 'sign_in' });
    expect(recordedScreenChoices(codexCliRuntime, { kind: 'sign_in', screenId: 'codex.sign_in' })).toEqual([]);
  });

  it('does not record a CLI that updated itself and quit: nothing is up to type into', async () => {
    readScreen.mockResolvedValueOnce(capture('cli_updated.0.163.0-cube-handoff.txt'));
    expect(await refreshStartupPrompt(session, codexCliRuntime)).toBeNull();
    expect(updateSession).not.toHaveBeenCalled();
  });
});
