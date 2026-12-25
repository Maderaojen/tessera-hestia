import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

let stateDir: string;
let registry: typeof import('../src/registry/index.js');
let sessionStream: typeof import('../src/streams/session-stream.js');

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-registry-store-test-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../src/registry/index.js');
  sessionStream = await import('../src/streams/session-stream.js');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
  vi.clearAllMocks();
});

const readDisk = async () => {
  const fs = await import('node:fs/promises');
  return JSON.parse(await fs.readFile(path.join(stateDir, 'registry.json'), 'utf-8')) as Array<{ id: string; alias: string | null }>;
};

describe('registry store', () => {
  it('keeps memory as it was, and publishes nothing, when a write fails', async () => {
    const fs = await import('node:fs/promises');
    const session = await registry.createSession('/some/project', 'proj-1');
    const events: unknown[] = [];
    const stop = sessionStream.observeAll((_id, event) => events.push(event));
    try {
      vi.mocked(fs.rename).mockRejectedValueOnce(new Error('disk full'));
      await expect(registry.updateSession(session.id, { alias: 'lost' })).rejects.toThrow('disk full');
      expect((await registry.getSession(session.id))?.alias).toBeNull();
      expect((await readDisk())[0]?.alias).toBeNull();
      expect(events).toEqual([]);

      // The failure doesn't wedge later changes.
      await registry.updateSession(session.id, { alias: 'kept' });
      expect((await registry.getSession(session.id))?.alias).toBe('kept');
      expect((await readDisk())[0]?.alias).toBe('kept');
      expect(events).toHaveLength(1);
    } finally {
      stop();
    }
  });

  it('gives back a claim whose write failed, so the poller is not locked out', async () => {
    const fs = await import('node:fs/promises');
    const session = await registry.createSession('/some/project', 'proj-1');
    const attempt = {
      provider: 'codex' as const, runtimeId: 'codex-cli' as const, providerSessionId: null, providerLaunchedAt: '2026-01-01T00:00:00Z',
      previousStatus: 'idle' as const, previousTurnPhase: 'idle' as const,
      launchProfile: { id: 'native:codex', provider: 'codex' as const, source: 'native' as const, delegate: { kind: 'native' as const, executable: 'codex' } },
    };
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error('disk full'));
    await expect(registry.beginPendingLaunch(session.id, attempt)).rejects.toThrow('disk full');
    expect(registry.ownsLaunchAttemptLocally(session.id, attempt.providerLaunchedAt)).toBe(false);
    expect((await registry.getSession(session.id))?.launchPending).toBeNull();

    expect(await registry.beginPendingLaunch(session.id, attempt)).toMatchObject({ status: 'launching' });
    expect(registry.ownsLaunchAttemptLocally(session.id, attempt.providerLaunchedAt)).toBe(true);
  });

  it('applies concurrent changes to one session one after another, losing none', async () => {
    const session = await registry.createSession('/some/project', 'proj-1');
    await Promise.all([
      registry.updateSession(session.id, { alias: 'a' }),
      registry.updateSession(session.id, { lastError: 'b' }),
      registry.updateConversation(session.id, 'missing', {}),
    ]);
    expect(await registry.getSession(session.id)).toMatchObject({ alias: 'a', lastError: 'b' });
    expect((await readDisk())[0]).toMatchObject({ alias: 'a', lastError: 'b' });
  });

  it('never grants two concurrent claims on the same session', async () => {
    const session = await registry.createSession('/some/project', 'proj-1');
    const attempt = (at: string) => ({
      provider: 'codex' as const, runtimeId: 'codex-cli' as const, providerSessionId: null, providerLaunchedAt: at,
      previousStatus: 'idle' as const, previousTurnPhase: 'idle' as const,
      launchProfile: { id: 'native:codex', provider: 'codex' as const, source: 'native' as const, delegate: { kind: 'native' as const, executable: 'codex' } },
    });
    const results = await Promise.all([
      registry.beginPendingLaunch(session.id, attempt('2026-01-01T00:00:00Z')),
      registry.beginPendingLaunch(session.id, attempt('2026-01-01T00:00:01Z')),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(registry.ownsLaunchAttemptLocally(session.id, '2026-01-01T00:00:01Z')).toBe(false);
  });

  it('writes the file as JSON.stringify(records, null, 2) would, with no file left beside it', async () => {
    const fs = await import('node:fs/promises');
    await registry.createSession('/some/project', 'proj-1');
    const second = await registry.createSession('/other/project', 'proj-2');
    await registry.updateSession(second.id, { alias: '第二\n行 "引號"' });
    const text = await fs.readFile(path.join(stateDir, 'registry.json'), 'utf-8');
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2));
    expect(JSON.parse(text)).toHaveLength(2);
    expect((await fs.readdir(stateDir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('settled waits for the changes asked for to be on disk', async () => {
    const session = await registry.createSession('/some/project', 'proj-1');
    void registry.updateSession(session.id, { alias: 'a' });
    void registry.updateSession(session.id, { alias: 'b' });
    await new Promise((resolve) => { setImmediate(resolve); });
    await registry.settled();
    expect((await readDisk())[0]?.alias).toBe('b');
  });

  it('takes away what a write cut off long ago left, never one that may be under way', async () => {
    const fs = await import('node:fs/promises');
    const old = 'registry.json.31506519-4c73-417a-9a0a-699bf1f48793.tmp';
    const fresh = 'registry.json.2bc81a19-fb07-499f-a6da-47b2d26fb826.tmp';
    const others = 'other.json.31506519-4c73-417a-9a0a-699bf1f48793.tmp';
    for (const name of ['registry.json', old, fresh, others]) await fs.writeFile(path.join(stateDir, name), '[]');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
    for (const name of [old, others]) await fs.utimes(path.join(stateDir, name), twoHoursAgo, twoHoursAgo);
    await registry.listAllSessions();
    expect((await fs.readdir(stateDir)).filter((name) => name.endsWith('.tmp')).sort()).toEqual([others, fresh].sort());
  });

  it('reads a mirrored turn list back as the conversation\'s own, and keeps one that differs', async () => {
    const { shareActiveTurns } = await import('../src/registry/store.js');
    const turn = (index: number) => ({ index, user: { text: `問 ${index}`, at: `2026-12-13T00:00:0${index}Z` }, assistant: { text: `答 ${index}` } });
    const record = (mirror: unknown[]) => ({
      id: 's', activeConversationId: 'c', turns: mirror,
      conversations: [{ id: 'c', turns: [turn(1), turn(2)] }],
    }) as unknown as Parameters<typeof shareActiveTurns>[0];

    const same = shareActiveTurns(record([turn(1), turn(2)]));
    expect(same.turns).toBe(same.conversations![0]!.turns);

    const differs = shareActiveTurns(record([turn(1), { ...turn(2), assistant: { text: '別的' } }]));
    expect(differs.turns).not.toBe(differs.conversations![0]!.turns);
    expect(differs.turns[1]!.assistant.text).toBe('別的');
  });

  it('writes each record\'s turns as they are now, the same list shared by two places written in both', async () => {
    const fs = await import('node:fs/promises');
    const store = await import('../src/registry/store.js');
    const session = await registry.createSession('/some/project', 'proj-1');
    const turn = (index: number, text: string) => ({ index, user: { text: `問 ${index}`, at: `2026-12-13T00:00:0${index}Z` }, assistant: { text, at: null } });
    const disk = async () => {
      const text = await fs.readFile(path.join(stateDir, 'registry.json'), 'utf-8');
      expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2));
      return JSON.parse(text) as Array<{ turns: unknown[]; conversations: { turns: unknown[] }[] }>;
    };
    const first = [turn(1, '答 "一"\n第二行')];
    await store.commit(session.id, (current) => ({ next: { ...current!, turns: first, conversations: [{ ...(current!.conversations?.[0] ?? {}), id: 'c1', turns: first } as never] }, result: null }));
    expect((await disk())[0]).toMatchObject({ turns: first, conversations: [{ turns: first }] });
    const second = [...first, turn(2, '答二')];
    await store.commit(session.id, (current) => ({ next: { ...current!, turns: second }, result: null }));
    expect((await disk())[0]).toMatchObject({ turns: second, conversations: [{ turns: first }] });
  });
});
