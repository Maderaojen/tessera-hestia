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
  return { ...actual, rename: vi.fn(actual.rename), copyFile: vi.fn(actual.copyFile) };
});

let stateDir: string;
let registry: typeof import('../src/registry/index.js');

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-registry-migrations-test-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../src/registry/index.js');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
  vi.clearAllMocks();
});

// What a record written by this build is stamped with. Kept a literal on
// purpose (not REGISTRY_SCHEMA_VERSION), so a bump has to be acknowledged here.
// v4 added the project-local session number; v5 moved janus snapshots off
// a versioned install path.
const CURRENT = 5;

const registryFile = () => path.join(stateDir, 'registry.json');
const readDisk = async () => {
  const fs = await import('node:fs/promises');
  return JSON.parse(await fs.readFile(registryFile(), 'utf-8')) as Array<Record<string, unknown>>;
};
const writeDisk = async (records: unknown[]) => {
  const fs = await import('node:fs/promises');
  await fs.writeFile(registryFile(), JSON.stringify(records), 'utf-8');
};
const writesSoFar = async () => {
  const fs = await import('node:fs/promises');
  return vi.mocked(fs.rename).mock.calls.length;
};

// A record from before projects (and every later field) existed.
const preProjectSession = (id: string) => ({
  id, tmuxName: `hestia-${id}`, cwd: '/some/project', alias: null, createdAt: '2026-01-01T00:00:00Z',
  provider: null, providerSessionId: null, providerSessionFile: null, providerLaunchedAt: null, status: 'idle',
  lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, lastError: null,
  pendingInteraction: null, turns: [], turnsSourceFile: null,
});

describe('registry schema version', () => {
  it('stamps records on disk only: memory and the API never see it', async () => {
    const session = await registry.createSession('/some/project', 'proj-1');
    expect((await readDisk())[0]).toMatchObject({ schemaVersion: CURRENT, id: session.id });
    expect(session).not.toHaveProperty('schemaVersion');
    registry.__resetForTests();
    const reloaded = await registry.getSession(session.id);
    expect(reloaded).toEqual(session);
    const { toPublicManagedSession } = await import('../src/session-dto/index.js');
    expect(toPublicManagedSession(reloaded!)).not.toHaveProperty('schemaVersion');
  });

  it('upgrades an unversioned file once, then loads it without migrating or writing', async () => {
    await writeDisk([preProjectSession('sess-1')]);
    const [migrated] = await registry.listSessions();
    expect(migrated).toMatchObject({ projectId: expect.any(String), conversations: [], clearPending: null, turnPhase: 'idle' });
    expect((await readDisk())[0]?.schemaVersion).toBe(CURRENT);

    registry.__resetForTests();
    const before = await writesSoFar();
    expect(await registry.listSessions()).toEqual([migrated]);
    expect(await writesSoFar()).toBe(before);
  });

  it('leaves the note files from before projects where they are (便箋 is gone, ADR 0129)', async () => {
    const fs = await import('node:fs/promises');
    const file = path.join(stateDir, 'notes', 'sess-1.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '[{"id":"n1","text":"買牛奶"}]', 'utf-8');
    await writeDisk([preProjectSession('sess-1')]);
    expect(await registry.listSessions()).toMatchObject([{ id: 'sess-1', projectId: expect.any(String) }]);
    expect(await fs.readdir(path.dirname(file))).toEqual(['sess-1.json']);
    expect(await fs.readFile(file, 'utf-8')).toBe('[{"id":"n1","text":"買牛奶"}]');
  });

  it('does not re-run old-shape upgrades on a current record', async () => {
    // Stamped as current, so it is taken as written — even though an
    // unversioned record of this shape would be upgraded.
    const stamped: Record<string, unknown> & { id: string } = { ...(await registry.createSession('/p', 'proj-1')), schemaVersion: CURRENT };
    delete stamped.turnPhase;
    await writeDisk([stamped]);
    registry.__resetForTests();
    const before = await writesSoFar();
    expect(await registry.getSession(stamped.id)).not.toHaveProperty('turnPhase');
    expect(await writesSoFar()).toBe(before);
  });

  it('upgrades only the unversioned records of a mixed file, keeping their order', async () => {
    const current = await registry.createSession('/some/project', 'proj-1');
    await writeDisk([{ ...current, schemaVersion: CURRENT }, preProjectSession('old')]);
    registry.__resetForTests();
    const sessions = await registry.listSessions();
    expect(sessions.map((session) => session.id)).toEqual([current.id, 'old']);
    expect(sessions[0]).toEqual(current);
    expect(sessions[1]?.projectId).not.toBe('proj-1');
    expect((await readDisk()).map((record) => record.schemaVersion)).toEqual([CURRENT, CURRENT]);
  });

  it("takes a newer build's record as it is", async () => {
    const session = await registry.createSession('/some/project', 'proj-1');
    await writeDisk([{ ...session, schemaVersion: 7, futureField: 'x' }]);
    registry.__resetForTests();
    const before = await writesSoFar();
    expect(await registry.getSession(session.id)).toMatchObject({ id: session.id, futureField: 'x' });
    expect(await writesSoFar()).toBe(before);
  });

  it('v1 → v2: the stuck hint moves out of lastError into stuckSince, and nothing else of v1 is re-run', async () => {
    const { STUCK_HINT_TEXT } = await import('../src/records/types.js');
    const stuck = await registry.createSession('/p', 'proj-1');
    const failed = await registry.createSession('/q', 'proj-1');
    const v1: Record<string, unknown> & { id: string } = { ...stuck, lastError: STUCK_HINT_TEXT, schemaVersion: 1 };
    delete v1.turnPhase; // a v1-only upgrade would have put this back
    await writeDisk([v1, { ...failed, lastError: 'launch failed', schemaVersion: 1 }]);
    registry.__resetForTests();
    const [upgraded, other] = await registry.listSessions();
    expect(upgraded).toMatchObject({ lastError: null, stuckSince: expect.any(String) });
    expect(upgraded).not.toHaveProperty('turnPhase');
    expect(other).toMatchObject({ lastError: 'launch failed' });
    expect(other?.stuckSince ?? null).toBeNull();
    expect((await readDisk()).map((record) => record.schemaVersion)).toEqual([CURRENT, CURRENT]);
  });

  it("v3 → v4: sessions are numbered per project by creation time, and each project's counter continues after them", async () => {
    const fs = await import('node:fs/promises');
    const { PROJECTS_PATH } = await import('../src/config.js');
    const project = (id: string) => ({ id, name: id, createdAt: '2026-01-01T00:00:00Z', deletedAt: null, paths: [] });
    await fs.writeFile(PROJECTS_PATH, JSON.stringify([project('a'), project('b')]));
    const v3 = (id: string, projectId: string, createdAt: string) => ({ ...preProjectSession(id), projectId, createdAt, turnPhase: 'idle', schemaVersion: 3 });
    await writeDisk([v3('a-late', 'a', '2026-03-01T00:00:00Z'), v3('b-only', 'b', '2026-02-01T00:00:00Z'), v3('a-early', 'a', '2026-01-01T00:00:00Z')]);
    registry.__resetForTests();

    const numbers = Object.fromEntries((await registry.listSessions()).map((session) => [session.id, session.sessionNumber]));
    expect(numbers).toEqual({ 'a-late': 2, 'b-only': 1, 'a-early': 1 });
    expect((await readDisk()).map((record) => record.schemaVersion)).toEqual([CURRENT, CURRENT, CURRENT]);
    const projectStore = await import('../src/project-store/index.js');
    expect(await projectStore.reserveSessionNumber('a')).toBe(3);
    expect(await projectStore.reserveSessionNumber('b')).toBe(2);
  });

  it('v2 → v3: an interrupted reply loses the zh-TW marker from its text and is flagged instead, in every stored copy', async () => {
    const session = await registry.createSession('/p', 'proj-1');
    const turn = (text: string) => ({ index: 1, user: { text: 'q', at: 'T1' }, assistant: { text, at: 'T2' } });
    const conversation = {
      id: 'c1', sequence: 1, kind: 'cli', provider: 'claude', launchProfile: null, providerSessionId: null, startedAt: 'T0', endedAt: null,
      startReason: 'launch', endReason: null, transcript: { state: 'pending', file: null, identity: null },
      lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null,
      turns: [turn('partial\n\n（已中斷）'), { ...turn('（已中斷）'), index: 2 }, { ...turn('fine'), index: 3 }],
    };
    await writeDisk([{ ...session, turns: [turn('partial\n\n（已中斷）')], conversations: [conversation], activeConversationId: 'c1', schemaVersion: 2 }]);
    registry.__resetForTests();
    const loaded = await registry.getSession(session.id);
    expect(loaded?.conversations?.[0]?.turns.map((t) => t.assistant)).toEqual([
      { text: 'partial', at: 'T2', interrupted: true },
      { text: '', at: 'T2', interrupted: true },
      { text: 'fine', at: 'T2' },
    ]);
    expect(loaded?.turns[0]?.assistant).toEqual({ text: 'partial', at: 'T2', interrupted: true });
    // Sent the old way still, for PWAs cached before the flag.
    const { toPublicConversation } = await import('../src/session-dto/index.js');
    expect(toPublicConversation(loaded!.conversations![0]!).turns.map((t) => t.assistant.text)).toEqual(['partial\n\n（已中斷）', '（已中斷）', 'fine']);
  });

  describe('v4 → v5: a janus snapshot recorded at a versioned install path points at the stable entry', () => {
    // Shaped like a real record from before (a janus account in a session and
    // its conversations); every value is made up.
    const home = '/home/someone';
    const versioned = `${home}/.local/share/janus/versions/0.2.0-0123456789abcdef/bin/janus`;
    const stable = `${home}/.local/bin/janus`;
    const janusProfile = (executable: string) => ({
      id: 'janus:claude:work', provider: 'claude', runtimeId: 'claude', source: 'janus', profileName: 'work',
      home: `${home}/.local/share/janus/profiles/work`, conversationRoot: `${home}/.local/share/janus/profiles/work/.claude/projects`,
      delegate: { kind: 'janus', executable },
    });
    const nativeProfile = {
      id: 'native:claude', provider: 'claude', runtimeId: 'claude', source: 'native', home: `${home}/.claude`,
      conversationRoot: `${home}/.claude/projects`, args: [], delegate: { kind: 'native', executable: 'claude' },
    };
    const conversation = (id: string, launchProfile: unknown) => ({
      id, sequence: 1, kind: 'cli', provider: 'claude', runtimeId: 'claude', launchProfile, providerSessionId: null, startedAt: 'T0', endedAt: null,
      startReason: 'launch', endReason: null, transcript: { state: 'pending', file: null, identity: null },
      lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null, turns: [],
    });
    const v4Record = () => ({
      ...preProjectSession('janus-1'), projectId: 'proj-1', provider: 'claude', runtimeId: 'claude', turnPhase: 'idle', sessionNumber: 1,
      launchProfile: janusProfile(versioned),
      conversations: [conversation('c1', janusProfile(versioned)), conversation('c2', nativeProfile), conversation('c3', null)],
      activeConversationId: 'c1', launchPending: null, resumePending: null, clearPending: null, schemaVersion: 4,
    });
    const backups = async () => {
      const fs = await import('node:fs/promises');
      return (await fs.readdir(path.join(stateDir, 'backups')).catch(() => [] as string[])).sort();
    };

    it('rewrites every stored janus executable, leaves the others, and backs the file up first', async () => {
      const fs = await import('node:fs/promises');
      await writeDisk([v4Record()]);
      const original = await fs.readFile(registryFile(), 'utf-8');
      const session = await registry.getSession('janus-1');
      expect(session?.launchProfile?.delegate.executable).toBe(stable);
      expect(session?.conversations?.map((c) => c.launchProfile?.delegate.executable ?? null)).toEqual([stable, 'claude', null]);
      const [disk] = await readDisk();
      expect(disk?.schemaVersion).toBe(CURRENT);
      expect(JSON.stringify(disk)).not.toContain('/.local/share/janus/versions/');
      const made = await backups();
      expect(made).toEqual([expect.stringMatching(/^registry-v5-\d{4}-\d{2}-\d{2}T/)]);
      expect(await fs.readFile(path.join(stateDir, 'backups', made[0]!, 'registry.json'), 'utf-8')).toBe(original);
    });

    it('runs once: a migrated file loads again without a write or another backup', async () => {
      await writeDisk([v4Record()]);
      const first = await registry.getSession('janus-1');
      registry.__resetForTests();
      const before = await writesSoFar();
      expect(await registry.getSession('janus-1')).toEqual(first);
      expect(await writesSoFar()).toBe(before);
      expect(await backups()).toHaveLength(1);
    });

    it('a pending launch or clear keeps its profile and command, rewritten the same way', async () => {
      const attempt = { attemptId: 'a1', previousStatus: 'ready', startedAt: 'T0' };
      await writeDisk([{ ...v4Record(), launchPending: { ...attempt, launchProfile: janusProfile(versioned) }, clearPending: { ...attempt, provider: 'claude', launchArgv: [versioned, 'run', 'work'], launchProfile: janusProfile(versioned) } }]);
      const session = await registry.getSession('janus-1');
      expect(session?.launchPending?.launchProfile.delegate.executable).toBe(stable);
      expect(session?.clearPending?.launchProfile?.delegate.executable).toBe(stable);
      expect(session?.clearPending?.launchArgv).toEqual([stable, 'run', 'work']);
    });

    it('when the backup fails, the file is left exactly as it was', async () => {
      const fs = await import('node:fs/promises');
      await writeDisk([v4Record()]);
      const original = await fs.readFile(registryFile(), 'utf-8');
      vi.mocked(fs.copyFile).mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
      const before = await writesSoFar();
      await expect(registry.getSession('janus-1')).rejects.toThrow();
      expect(await writesSoFar()).toBe(before);
      expect(await fs.readFile(registryFile(), 'utf-8')).toBe(original);
    });

    it('when the write fails, the file is left exactly as it was', async () => {
      const fs = await import('node:fs/promises');
      await writeDisk([v4Record()]);
      const original = await fs.readFile(registryFile(), 'utf-8');
      vi.mocked(fs.rename).mockRejectedValueOnce(Object.assign(new Error('io'), { code: 'EIO' }));
      await expect(registry.getSession('janus-1')).rejects.toThrow();
      expect(await fs.readFile(registryFile(), 'utf-8')).toBe(original);
    });
  });
});
