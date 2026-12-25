import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
}));

let stateDir: string;
let registry: typeof import('../../src/registry/index.js');

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-adopted-test-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../../src/registry/index.js');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const ID = '60b0002e-474c-4264-9609-b462b98b465b';
const turn = (text: string, at: string) => ({ user: { text, at }, assistant: { text: 'ok', at } });

describe('a session moved in from an outside tmux', () => {
  it('is an ended session with the conversation as its active one, ready for the ordinary continue', async () => {
    const { lifecycleOffers } = await import('../../src/runtimes/lifecycle-offers.js');
    const { toPublicManagedSession } = await import('../../src/session-dto/index.js');
    const profile = { id: 'native:claude', provider: 'claude' as const, runtimeId: 'claude-code' as const, source: 'native' as const, home: '/h', conversationRoot: '/h/projects', args: [], delegate: { kind: 'native' as const, executable: 'claude' } };
    const turns = [turn('first', '2026-10-24T06:15:00.000Z'), turn('second', '2026-10-24T06:16:00.000Z')] as never;
    const session = await registry.createAdoptedSession({
      cwd: '/w/typhoon', projectId: 'p1', sessionNumber: 3, provider: 'claude', runtimeId: 'claude-code', launchProfile: profile,
      providerSessionId: ID, transcriptFile: '/h/projects/-w-typhoon/x.jsonl', turns,
      adoptedFrom: { server: 'default', tmuxSession: '0', paneId: '%0', panePid: 36870, at: '2026-10-24T07:00:00.000Z' },
    });
    const stored = (await registry.getSession(session.id))!;
    expect(stored).toMatchObject({ status: 'dead', provider: 'claude', providerSessionId: ID, sessionNumber: 3, lastUserMessageText: 'second' });
    expect(lifecycleOffers(stored).continueActive).toEqual({ state: 'ready' });
    const conversation = stored.conversations![0]!;
    // Its earlier turns are its history; only later ones get imported.
    expect(conversation).toMatchObject({ startReason: 'adopted', transcriptTurnOffset: 0, transcript: { state: 'resolved', identity: 'pinned_id' } });
    expect(conversation.turns).toHaveLength(2);
    const dto = toPublicManagedSession(stored);
    expect(dto.adoptedFrom).toEqual({ server: 'default', tmuxSession: '0' });
    expect(dto.conversations[0]!.startReason).toBe('adopted');
    expect(dto.recoverable).toBe(true);
  });
});
