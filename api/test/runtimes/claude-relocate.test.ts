import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeProjectDirName } from '../../src/runtimes/claude-outside.js';
import { claudeFolderOf, copyClaudeMemory, relocateClaudeConversationIds, relocateClaudeConversations } from '../../src/runtimes/claude-relocate.js';

// Claude Code's conversations after their folder moved
// (runtimes/claude-relocate.ts), in a fake
// account home; and Claude's folder-name rule against real names.

describe('claudeProjectDirName (Claude Code 2.1.337, compatibility)', () => {
  // Real folder names under ~/.claude/projects and the cwd their transcripts
  // record, seen on this host 2026-12-08 (Claude Code 2.1.332–2.1.337).
  const SAMPLES: [cwd: string, dir: string][] = [
    ['/Users/jen-mbpr/work/2026/tessera-hestia', '-Users-jen-mbpr-work-2026-tessera-hestia'],
    ['/Users/jen-mbpr/.config/madera/hestia-dev/usage-probe', '-Users-jen-mbpr--config-madera-hestia-dev-usage-probe'],
    ['/Users/jen-mbpr/AndroidStudioProjects/NexusSSH', '-Users-jen-mbpr-AndroidStudioProjects-NexusSSH'],
    [
      '/private/tmp/claude-501/-Users-jen-mbpr-work-2026-tessera-hestia/17a6282d-719d-4d67-b60d-5fdcdf766e91/scratchpad/e2e-r34/work',
      '-private-tmp-claude-501--Users-jen-mbpr-work-2026-tessera-hestia-17a6282d-719d-4d67-b60d-5fdcdf766e91-scratchpad-e2e-r34-work',
    ],
  ];

  it.each(SAMPLES)('names %s as Claude does', (cwd, dir) => {
    expect(claudeProjectDirName(cwd)).toBe(dir);
  });
});

let home: string;
let root: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'hestia-claude-home-'));
  root = path.join(home, 'projects');
  await mkdir(root);
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const line = (record: object) => `${JSON.stringify(record)}\n`;
/** A project folder of Claude's for `cwd`, with a transcript recording `recorded` (a subfolder, say). */
async function project(cwd: string, id: string, recorded: string[] = [cwd]): Promise<string> {
  const dir = path.join(root, claudeProjectDirName(cwd));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${id}.jsonl`), [line({ type: 'summary' }), ...recorded.map((at) => line({ type: 'user', cwd: at }))].join(''));
  return dir;
}

describe('relocateClaudeConversations', () => {
  const move = { from: '/w/old-name', to: '/w/new-name' };

  it('finds a folder by the cwd its transcripts record, not by its name', async () => {
    // A cd during the conversation: the first record is a subfolder.
    const dir = await project('/w/old-name', 'a1', ['/w/old-name/api', '/w/old-name']);
    expect(await claudeFolderOf(dir)).toBe('/w/old-name');
    // Same name as /w/old/name would have; its transcripts say otherwise.
    await mkdir(path.join(root, 'stray'));
    expect(await claudeFolderOf(path.join(root, 'stray'))).toBeNull();
  });

  it('renames the folder and its subfolders\' folders, leaving the transcripts as they are', async () => {
    await project('/w/old-name', 'a1');
    await project('/w/old-name/api', 'b2');
    await project('/w/old-names', 'c3');
    const before = await readFile(path.join(root, '-w-old-name', 'a1.jsonl'), 'utf8');

    expect(await relocateClaudeConversations(move, root, false)).toBe(2);
    expect((await readdir(root)).sort()).toEqual(['-w-old-name', '-w-old-name-api', '-w-old-names']);

    expect(await relocateClaudeConversations(move, root, true)).toBe(2);
    expect((await readdir(root)).sort()).toEqual(['-w-new-name', '-w-new-name-api', '-w-old-names']);
    expect(await readFile(path.join(root, '-w-new-name', 'a1.jsonl'), 'utf8')).toBe(before);
  });

  it('merges into a folder already there, never overwriting: the memory index keeps both, another memory file kept beside it', async () => {
    const old = await project('/w/old-name', 'a1');
    await mkdir(path.join(old, 'memory'));
    await writeFile(path.join(old, 'memory', 'MEMORY.md'), '- [Old](old.md)\n');
    await writeFile(path.join(old, 'memory', 'notes.md'), 'old notes');
    const fresh = await project('/w/new-name', 'z9');
    await mkdir(path.join(fresh, 'memory'));
    await writeFile(path.join(fresh, 'memory', 'MEMORY.md'), '- [New](new.md)');
    await writeFile(path.join(fresh, 'memory', 'notes.md'), 'new notes');
    // The same transcript name in both (ids don't collide, but if one does).
    await writeFile(path.join(old, 'z9.jsonl'), line({ type: 'user', cwd: '/w/old-name' }));

    expect(await relocateClaudeConversations(move, root, true)).toBe(1);
    expect(await readdir(root)).toEqual(['-w-new-name']);
    const merged = path.join(root, '-w-new-name');
    expect((await readdir(merged)).sort()).toEqual(['a1.jsonl', 'memory', 'z9-moved.jsonl', 'z9.jsonl']);
    expect((await readdir(path.join(merged, 'memory'))).sort()).toEqual(['MEMORY.md', 'notes-moved.md', 'notes.md']);
    expect(await readFile(path.join(merged, 'memory', 'MEMORY.md'), 'utf8')).toBe('- [New](new.md)\n\n- [Old](old.md)\n');
    expect(await readFile(path.join(merged, 'memory', 'notes.md'), 'utf8')).toBe('new notes');
    expect(await readFile(path.join(merged, 'memory', 'notes-moved.md'), 'utf8')).toBe('old notes');
  });

  it('moves a folder that has only its memory, by its exact name', async () => {
    const dir = path.join(root, '-w-old-name');
    await mkdir(path.join(dir, 'memory'), { recursive: true });
    await writeFile(path.join(dir, 'memory', 'MEMORY.md'), '- [A](a.md)\n');
    // Only memory too, but a sibling's name: not this folder's.
    await mkdir(path.join(root, '-w-old-name-api', 'memory'), { recursive: true });

    expect(await relocateClaudeConversations(move, root, true)).toBe(1);
    expect((await readdir(root)).sort()).toEqual(['-w-new-name', '-w-old-name-api']);
  });

  it('moves the new root\'s folder after a reroot brought conversations into it (they record the old root)', async () => {
    // 確認根目錄 /w → /w/old-name moved c1 (recorded at /w) in; then /w/old-name is renamed (Q-T1560).
    const dir = path.join(root, claudeProjectDirName('/w/old-name'));
    await mkdir(dir);
    await writeFile(path.join(dir, 'c1.jsonl'), line({ type: 'user', cwd: '/w' }));
    // Another folder of the same name, its transcripts saying so: not this move's.
    await project('/w/old.name-x', 'x1');

    expect(await relocateClaudeConversations(move, root, true)).toBe(1);
    expect((await readdir(root)).sort()).toEqual(['-w-new-name', '-w-old-name-x']);
    expect(await readdir(path.join(root, '-w-new-name'))).toEqual(['c1.jsonl']);
  });

  it('leaves a folder whose new name would be past Claude\'s limit, and says so', async () => {
    await project('/w/old-name', 'a1');
    const long = { from: '/w/old-name', to: `/w/${'x'.repeat(220)}` };
    await expect(relocateClaudeConversations(long, root, true)).rejects.toMatchObject({ code: 'conversations_name_too_long' });
    expect(await readdir(root)).toEqual(['-w-old-name']);
  });
});

describe('relocateClaudeConversationIds (a reroot)', () => {
  it('moves only those conversations into the new folder\'s, a name taken there kept beside it; plan counts only', async () => {
    const from = path.join(root, claudeProjectDirName('/w'));
    const to = path.join(root, claudeProjectDirName('/w/app'));
    await mkdir(path.join(from, 'c1', 'subagents'), { recursive: true });
    await writeFile(path.join(from, 'c1.jsonl'), line({ cwd: '/w' }));
    await writeFile(path.join(from, 'c2.jsonl'), line({ cwd: '/w' }));
    await mkdir(path.join(from, 'memory'));
    await mkdir(to);
    await writeFile(path.join(to, 'c2.jsonl'), line({ cwd: '/w/app' }));

    expect(await relocateClaudeConversationIds(['c1', 'c2', 'gone', '../x'], '/w', '/w/app', root, false)).toBe(2);
    expect((await readdir(from)).sort()).toEqual(['c1', 'c1.jsonl', 'c2.jsonl', 'memory']);

    expect(await relocateClaudeConversationIds(['c1', 'c2'], '/w', '/w/app', root, true)).toBe(2);
    expect((await readdir(to)).sort()).toEqual(['c1', 'c1.jsonl', 'c2-moved.jsonl', 'c2.jsonl']);
    expect(await readdir(from)).toEqual(['memory']);
  });

  it('is what relocateClaudeConversations does for a reroot', async () => {
    const from = path.join(root, claudeProjectDirName('/w'));
    await mkdir(from);
    await writeFile(path.join(from, 'c1.jsonl'), line({ cwd: '/w' }));
    expect(await relocateClaudeConversations({ mode: 'reroot', from: '/w', to: '/w/app', conversationIds: ['c1'] }, root, true)).toBe(1);
    expect(await readdir(path.join(root, claudeProjectDirName('/w/app')))).toEqual(['c1.jsonl']);
  });
});

describe('copyClaudeMemory (a reroot)', () => {
  it('copies the old root\'s memory to the new root\'s, keeping the old; a taken name beside it, the index gets the lines it lacks', async () => {
    const from = path.join(root, claudeProjectDirName('/w'), 'memory');
    const to = path.join(root, claudeProjectDirName('/w/app'), 'memory');
    await mkdir(from, { recursive: true });
    await writeFile(path.join(from, 'MEMORY.md'), '- [Ship](ship.md) — how we ship\n- [Tests](tests.md) — what runs\n');
    await writeFile(path.join(from, 'ship.md'), 'old ship');
    await writeFile(path.join(from, 'tests.md'), 'tests');
    await mkdir(to, { recursive: true });
    await writeFile(path.join(to, 'MEMORY.md'), '- [Tests](tests.md) — what runs\n');
    await writeFile(path.join(to, 'tests.md'), 'new tests');

    expect(await copyClaudeMemory('/w', '/w/app', root, false)).toBe(2);
    expect((await readdir(to)).sort()).toEqual(['MEMORY.md', 'tests.md']);

    expect(await copyClaudeMemory('/w', '/w/app', root, true)).toBe(2);
    expect((await readdir(to)).sort()).toEqual(['MEMORY.md', 'ship.md', 'tests-moved.md', 'tests.md']);
    expect(await readFile(path.join(to, 'tests.md'), 'utf8')).toBe('new tests');
    expect(await readFile(path.join(to, 'MEMORY.md'), 'utf8')).toBe('- [Tests](tests.md) — what runs\n- [Ship](ship.md) — how we ship\n');
    expect((await readdir(from)).sort()).toEqual(['MEMORY.md', 'ship.md', 'tests.md']);
  });

  it('copies nothing when the old root has no memory, and makes no folder', async () => {
    expect(await copyClaudeMemory('/w', '/w/app', root, true)).toBe(0);
    expect(await readdir(root)).toEqual([]);
  });
});
