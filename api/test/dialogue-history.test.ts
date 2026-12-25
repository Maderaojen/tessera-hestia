import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectHistory, type DialogueHistoryDeps } from '../src/dialogue/history.js';

// A project's archived conversations from this host and other hosts' copies: fixtures in a temp dir, in every layout the
// archive has had.

const SESSION_UUID = '0f2c3a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b';
let dir: string;
let deps: DialogueHistoryDeps;

const turn = (index: number, at: string, text: string) => ({ index, user: { text, at }, assistant: { text: `re: ${text}`, at } });
const rows = (...list: object[]) => list.map((row) => JSON.stringify(row)).join('\n') + '\n';

async function put(file: string, content: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  dir = await mkdtemp(path.join(os.tmpdir(), 'dialogue-history-test-'));
  const local = path.join(dir, 'dialogue', 'quasar.local');
  const peers = path.join(dir, 'peers');
  const v2 = { archiveVersion: 2, host: 'quasar.local', projectId: 'local-p' };

  // This host: a version-2 conversation, its recap beside it (not an archive).
  await put(path.join(local, 'claude', 'hestia-s1', 'c1.jsonl'), rows(
    { ...turn(1, '2026-10-01T00:00:00.000Z', 'hello'), sessionId: 's1', conversationId: 'c1', tmuxName: 'hestia-s1', cwd: '/work/hestia', provider: 'claude', ...v2 },
    { ...turn(2, '2026-10-01T00:05:00.000Z', 'next'), sessionId: 's1', conversationId: 'c1', tmuxName: 'hestia-s1', cwd: '/work/hestia', provider: 'claude', ...v2 },
  ));
  await put(path.join(local, 'claude', 'hestia-s1', 'c1.recap.json'), '{}');
  // Version 1, no project id: the registry knows its tmux.
  await put(path.join(local, 'claude', 'hestia-s2', 'c2.jsonl'), rows(
    { ...turn(1, '2026-10-05T00:00:00.000Z', 'from the registry'), sessionId: 's2', conversationId: 'c2', tmuxName: 'hestia-s2', cwd: '/tmp', provider: 'claude' },
  ));
  // Version 1 in another project's folder, and one in no project's.
  await put(path.join(local, 'codex', 'hestia-s3', 'c3.jsonl'), rows(
    { ...turn(1, '2026-10-06T00:00:00.000Z', 'other project'), sessionId: 's3', conversationId: 'c3', tmuxName: 'hestia-s3', cwd: '/work/other/app', provider: 'codex' },
  ));
  await put(path.join(local, 'claude', 'hestia-s4', 'c4.jsonl'), rows(
    { ...turn(1, '2026-10-07T00:00:00.000Z', 'nowhere'), sessionId: 's4', conversationId: 'c4', tmuxName: 'hestia-s4', cwd: '/nowhere', provider: 'claude' },
  ));
  // The layout before the provider folder: <host>/<session uuid>/<conversation>.jsonl.
  await put(path.join(local, SESSION_UUID, 'c8.jsonl'), rows(
    { ...turn(1, '2026-12-01T00:00:00.000Z', 'old layout'), sessionId: SESSION_UUID, conversationId: 'c8', tmuxName: `hestia-${SESSION_UUID}`, provider: 'claude', ...v2 },
  ));

  // pulsar's copy: its projects with their remotes, and which project each tmux was.
  await put(path.join(peers, 'pulsar', 'peer.json'), JSON.stringify({
    v: 1, peer: 'pulsar', pulledAt: '2026-12-20T05:06:14.261Z', dialogueSource: '~/x',
    projects: [
      { id: 'peer-p', name: 'hestia', path: '/srv/hestia', remote: 'git@github-someone:Org/repo.git', deletedAt: '2026-10-01T00:00:00.000Z' },
      { id: 'peer-other', name: 'other', path: '/srv/other', remote: 'github.com/Org/other' },
    ],
    folders: {
      'fabrica-aaa': { projectId: 'peer-p', cwd: '/srv/hestia' },
      // A tmux in a folder the project has since moved from; another tmux there says which project it was.
      'fabrica-old': { projectId: 'peer-p', cwd: '/srv/old-name' },
      'fabrica-fff': { cwd: '/srv/old-name' },
    },
  }));
  const peerDialogue = path.join(peers, 'pulsar', 'dialogue');
  // The oldest layout under the old host name: one file a tmux, rows with no conversation id.
  // Its second turn is the same turn as c1's first (the same time and words).
  await put(path.join(peerDialogue, 'Old-Host-01', 'claude', 'fabrica-aaa.jsonl'), rows(
    { ...turn(1, '2026-09-20T00:00:00.000Z', 'on pulsar'), sessionId: 'aaa', tmuxName: 'fabrica-aaa', cwd: '/srv/tmux-adaptor', provider: 'claude' },
    { ...turn(2, '2026-10-01T00:00:00.000Z', 'hello'), sessionId: 'aaa', tmuxName: 'fabrica-aaa', cwd: '/srv/tmux-adaptor', provider: 'claude' },
  ));
  await put(path.join(peerDialogue, 'Old-Host-01', 'claude', 'fabrica-fff.jsonl'), rows(
    { ...turn(1, '2026-09-25T00:00:00.000Z', 'in the old folder'), sessionId: 'fff', tmuxName: 'fabrica-fff', cwd: '/srv/old-name', provider: 'claude' },
  ));
  // Version 2 with the peer's project id, and a broken row.
  await put(path.join(peerDialogue, 'pulsar', 'claude', 'hestia-bbb', 'c5.jsonl'),
    rows({ ...turn(1, '2026-11-01T00:00:00.000Z', 'later on pulsar'), sessionId: 'bbb', conversationId: 'c5', tmuxName: 'hestia-bbb', cwd: '/srv/hestia', provider: 'claude', archiveVersion: 2, host: 'pulsar', projectId: 'peer-p' })
    + '{"index": 2, "user": \n');
  // Another project's (by its folder), and one in no project's folder.
  await put(path.join(peerDialogue, 'pulsar', 'claude', 'hestia-ccc', 'c6.jsonl'), rows(
    { ...turn(1, '2026-11-02T00:00:00.000Z', 'other on pulsar'), sessionId: 'ccc', conversationId: 'c6', tmuxName: 'hestia-ccc', cwd: '/srv/other/sub', provider: 'claude' },
  ));
  await put(path.join(peerDialogue, 'pulsar', 'codex', 'hestia-ddd', 'c7.jsonl'), rows(
    { ...turn(1, '2026-11-03T00:00:00.000Z', 'lost'), sessionId: 'ddd', conversationId: 'c7', tmuxName: 'hestia-ddd', cwd: '/elsewhere', provider: 'codex' },
  ));
  // A copy without a valid peer.json is skipped whole.
  await put(path.join(peers, 'broken', 'peer.json'), '{"v": 1, "projects": "nope"}');
  await put(path.join(peers, 'broken', 'dialogue', 'nova', 'claude', 'hestia-eee', 'c9.jsonl'), rows(
    { ...turn(1, '2026-11-04T00:00:00.000Z', 'never read'), sessionId: 'eee', conversationId: 'c9', tmuxName: 'hestia-eee', cwd: '/srv/hestia', provider: 'claude', projectId: 'peer-p' },
  ));

  deps = {
    dialogueRoot: path.join(dir, 'dialogue'),
    peersDir: peers,
    projects: async () => [
      { id: 'local-p', root: '/work/hestia', links: [] },
      { id: 'other', root: '/work/other', links: [] },
    ],
    sessions: async () => [{ tmuxName: 'hestia-s2', projectId: 'local-p' }],
    remoteOf: async (folder) => (folder === '/work/hestia' ? 'https://github.com/Org/repo' : null),
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const brief = (history: Awaited<ReturnType<typeof projectHistory>>) => history.conversations.map((one) => ({
  host: one.host, peer: one.peer, conversationId: one.conversationId, turns: one.turns.map((each) => each.user.text),
}));

describe('projectHistory', () => {
  it("gives this host's and other hosts' conversations of the same repository, each turn once", async () => {
    const history = await projectHistory('local-p', deps);
    expect(brief(history)).toEqual([
      { host: 'old-host-01', peer: 'pulsar', conversationId: 'aaa', turns: ['on pulsar', 'hello'] },
      { host: 'old-host-01', peer: 'pulsar', conversationId: 'fff', turns: ['in the old folder'] },
      { host: 'quasar', peer: null, conversationId: 'c1', turns: ['next'] },
      { host: 'quasar', peer: null, conversationId: 'c2', turns: ['from the registry'] },
      { host: 'pulsar', peer: 'pulsar', conversationId: 'c5', turns: ['later on pulsar'] },
      { host: 'quasar', peer: null, conversationId: 'c8', turns: ['old layout'] },
    ]);
    expect(history.droppedTurns).toBe(1);
    expect(history.unmatched).toBe(2);
    expect(history.problems).toEqual({ unreadable: 0, malformedRows: 1, invalidPeers: 1 });
  });

  it("reads the oldest records' session and tmux from their names and rows", async () => {
    const history = await projectHistory('local-p', deps);
    expect(history.conversations[0]).toMatchObject({ sessionId: 'aaa', tmuxName: 'fabrica-aaa', provider: 'claude' });
    expect(history.conversations.at(-1)).toMatchObject({ sessionId: SESSION_UUID, tmuxName: `hestia-${SESSION_UUID}`, provider: 'claude' });
  });

  it("keeps to this host's archive for a project whose root has no remote", async () => {
    expect(brief(await projectHistory('other', deps))).toEqual([
      { host: 'quasar', peer: null, conversationId: 'c3', turns: ['other project'] },
    ]);
  });

  it('reads no copies without a peers folder, and a missing archive has nothing', async () => {
    expect(brief(await projectHistory('local-p', { ...deps, peersDir: null })).map((one) => one.conversationId)).toEqual(['c1', 'c2', 'c8']);
    const empty = await projectHistory('local-p', { ...deps, dialogueRoot: path.join(dir, 'none'), peersDir: path.join(dir, 'none') });
    expect(empty).toEqual({ conversations: [], unmatched: 0, droppedTurns: 0, problems: { unreadable: 0, malformedRows: 0, invalidPeers: 0 } });
  });
});

describe('ModuleHost.dialogue.history', () => {
  it("is the backend's port onto this host's archive and the peers' copies", async () => {
    vi.resetModules();
    vi.stubEnv('HESTIA_STATE_DIR', path.join(dir, 'state'));
    vi.stubEnv('HESTIA_DIALOGUE_ROOT', path.join(dir, 'dialogue'));
    try {
      const { moduleDialogue } = await import('../src/module-host/conversations.js');
      const history = await moduleDialogue.history!('local-p');
      expect(history.conversations.map((one) => one.conversationId)).toEqual(['c1', 'c8']);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
