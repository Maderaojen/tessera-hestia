import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LaunchProfileSnapshot } from '../../src/records/types.js';

// A continued conversation whose CLI stops at its trust question before it
// can be told to hold that conversation (Agy): the session is still on its
// way up, and the question is shown in the chat and answered from it all
// the same.

let pane = '';
const sendKey = vi.fn(async () => {});
vi.mock('../../src/multiplexer/index.js', () => ({
  readScreen: vi.fn(async () => pane),
  sessionExists: vi.fn(async () => true),
  sessionPresence: vi.fn(async () => 'present'),
  sessionLiveness: vi.fn(async () => 'alive'),
  runtimePid: vi.fn(async () => null),
  sendKey: (...args: unknown[]) => sendKey(...(args as [])),
}));

const screen = (name: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'launch-screens', 'agy', name), 'utf8');
const T = new Date().toISOString();
const AGY = { id: 'native:agy', provider: 'gemini', runtimeId: 'agy', source: 'native', home: '/h/.gemini', delegate: { kind: 'native', executable: 'agy' } } as unknown as LaunchProfileSnapshot;

let stateDir: string;
beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-transition-screen-'));
  process.env.HESTIA_STATE_DIR = stateDir;
});
afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

it('shows the trust question of a CLI still on its way up, and answers it', async () => {
  const registry = await import('../../src/registry/index.js');
  const { reconcileClear } = await import('../../src/sync/transitionReconciler.js');
  const { answerSessionStartupPrompt } = await import('../../src/services/interaction.js');
  const { sessionFor } = await import('../../src/session-dto/index.js');
  const { id } = await registry.createSession('/p', 'proj-1');
  const claim = { provider: 'gemini' as const, runtimeId: 'agy' as const, providerSessionId: 'sid-1', providerLaunchedAt: T, launchProfile: AGY };
  await registry.beginPendingLaunch(id, { ...claim, previousStatus: 'idle' });
  const conversationId = (await registry.commitConversationLaunch(id, claim, T))!.activeConversationId!;
  await registry.updateConversation(id, conversationId, { transcript: { state: 'resolved', file: '/h/t.db', identity: 'verified_metadata' }, turns: [{ index: 0, user: { text: 'x', at: T }, assistant: { text: 'y', at: T } }] as never });
  await registry.endActiveConversation(id, 'cli_exit');
  expect(await registry.beginConversationSwitch(id, {
    attemptId: 'a1', conversationId: null, targetConversationId: conversationId, exitProvider: 'gemini', newProviderSessionId: 'sid-1', launchArgv: ['agy'],
    startedAt: T, previousStatus: 'idle', phase: 'waiting_exit', launchStartedAt: null,
  })).toBeTruthy();
  await registry.beginPendingClearLaunch(id, 'a1');
  registry.releaseClearAttempt(id, 'a1');

  pane = screen('workspace_trust+trust.1.5.20-resume-untrusted.txt');
  for (let look = 0; look < 3; look++) await reconcileClear((await registry.getSession(id))!);
  const waiting = (await registry.getSession(id))!;
  expect(waiting.clearPending).toBeTruthy();
  expect(sessionFor({ query: {} } as never, waiting).startupPrompt).toMatchObject({ kind: 'workspace_trust', runtimeId: 'agy', choices: expect.arrayContaining(['trust']) });

  sendKey.mockImplementation(async () => { pane = screen('input_ready.1.5.20-resumed.txt'); });
  expect(await answerSessionStartupPrompt(id, 'trust')).toMatchObject({ kind: 'answered' });
  expect(sendKey).toHaveBeenCalledWith(waiting.tmuxName, 'Enter');
  expect((await registry.getSession(id))!.startupPrompt).toBeNull();
});
