import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FsBrowserError, listDirectory, searchDirectories } from '../src/files/fs-browser.js';
import { createProtectedFolders, PermissionPending, useProtectedFolders, type ProtectedFolders } from '../src/host-platform/protected-folders.js';

let root: string;

beforeEach(async () => {
  // Real path: listings resolve symlinks (macOS's tmpdir is behind /var -> /private/var).
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fs-browser-test-')));
  await mkdir(path.join(root, 'child-dir'));
  await writeFile(path.join(root, 'a-file.txt'), 'hi');
  await symlink(path.join(root, 'child-dir'), path.join(root, 'link-to-dir'));
  await symlink(path.join(root, 'a-file.txt'), path.join(root, 'link-to-file'));
  await symlink(path.join(root, 'does-not-exist'), path.join(root, 'broken-link'));
});

afterEach(async () => {
  useProtectedFolders(null);
  await import('node:fs/promises').then((fs) => fs.rm(root, { recursive: true, force: true }));
});

describe('listDirectory', () => {
  it('lists real subdirectories, resolved symlinked dirs, and excludes files/broken links', async () => {
    const listing = await listDirectory(root);
    const names = listing.entries.map((e) => e.name).sort();
    expect(names).toEqual(['child-dir', 'link-to-dir']);
  });

  it("gives each folder its last change (the picker's sort by date)", async () => {
    const listing = await listDirectory(root);
    for (const entry of listing.entries) expect(Number.isNaN(Date.parse(entry.modifiedAt ?? ''))).toBe(false);
  });

  it('reports the parent directory', async () => {
    const listing = await listDirectory(root);
    expect(listing.parent).toBe(path.dirname(root));
  });

  it('throws NOT_FOUND for a missing path', async () => {
    await expect(listDirectory(path.join(root, 'nope'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('throws NOT_A_DIRECTORY when pointed at a file', async () => {
    await expect(listDirectory(path.join(root, 'a-file.txt'))).rejects.toMatchObject({
      code: 'NOT_A_DIRECTORY',
    });
  });

  it('is an instance of FsBrowserError on failure', async () => {
    try {
      await listDirectory(path.join(root, 'nope'));
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(FsBrowserError);
    }
  });
});

 describe('searchDirectories', () => {
  it('matches deep contiguous relative paths and excludes files', async () => {
    await mkdir(path.join(root, 'dev-tools', 'hestia'), { recursive: true });
    const result = await searchDirectories(root, 'TOOLS/HEST');
    expect(result.entries.map((e) => e.relativePath)).toEqual(['dev-tools/hestia']);
    expect(result.complete).toBe(false); // fixture includes a skipped symlink subtree
    expect(result.incompleteReasons).toContain('symlink');
  });
  it('marks bounded searches incomplete instead of proving uniqueness', async () => {
    const result = await searchDirectories(root, 'child', { maxEntries: 1 });
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toContain('limit');
  });
  it('honours an already cancelled request', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(searchDirectories(root, 'x', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('validates home and relative direct paths against an explicit base', async () => {
    expect((await listDirectory('../child-dir', path.join(root, 'child-dir'))).path).toBe(path.join(root, 'child-dir'));
  });
 });

// The cases reported on 2026-10-31.
describe('searching by path query', () => {
  async function tree(base: string, folders: string[]): Promise<void> {
    for (const folder of folders) await mkdir(path.join(base, folder), { recursive: true });
  }
  it('/doc finds folders whose name starts with doc at any depth, not every folder under them', async () => {
    const base = path.join(root, 'q'); await tree(base, ['docs/api/v1', 'work/hestia/docs/guides', 'work/mydocs', 'web/components/dropdown']);
    const result = await searchDirectories(base, '/doc');
    expect(result.entries.map((e) => e.relativePath)).toEqual(['docs', 'work/hestia/docs']);
    expect(result.complete).toBe(true);
  });
  it('/filename finds the name wherever it is', async () => {
    const base = path.join(root, 'q'); await tree(base, ['a/b/filename-tools', 'filenames', 'other']);
    expect((await searchDirectories(base, '/filename')).entries.map((e) => e.relativePath)).toEqual(['filenames', 'a/b/filename-tools']);
  });
  it('ranks before cutting to the limit: the best match is kept even when found last', async () => {
    const base = path.join(root, 'q'); await tree(base, ['a/xdoc', 'b/xdoc', 'c/d/e/doc']);
    const result = await searchDirectories(base, 'doc', { maxResults: 1 });
    expect(result.entries.map((e) => e.relativePath)).toEqual(['c/d/e/doc']);
    expect(result.incompleteReasons).toContain('limit');
  });
  it('does not go into dependencies and caches unless the query names them', async () => {
    const base = path.join(root, 'q'); await tree(base, ['app/node_modules/docs-lib', 'app/.git/docs', 'app/docs']);
    expect((await searchDirectories(base, '/doc')).entries.map((e) => e.relativePath)).toEqual(['app/docs']);
    expect((await searchDirectories(base, '/node_modules/doc')).entries.map((e) => e.relativePath)).toEqual(['app/node_modules/docs-lib']);
  });
  it('does not go into hidden folders unless the query names them', async () => {
    const base = path.join(root, 'q'); await tree(base, ['.vscode-ext/x/docs', 'notes/docs']);
    expect((await searchDirectories(base, '/doc')).entries.map((e) => e.relativePath)).toEqual(['notes/docs']);
    expect((await searchDirectories(base, '/.vscode-ext/x/doc')).entries.map((e) => e.relativePath)).toEqual(['.vscode-ext/x/docs']);
  });
  it('does not go into build output: an app build folder would use up the time', async () => {
    const base = path.join(root, 'q'); await tree(base, ['web/ios/App/build/docs', 'desktop/target/docs', 'web/docs']);
    expect((await searchDirectories(base, '/doc')).entries.map((e) => e.relativePath)).toEqual(['web/docs']);
  });
  it('the skipped folders do not use up the directory limit', async () => {
    const base = path.join(root, 'q');
    await tree(base, Array.from({ length: 30 }, (_, i) => `node_modules/p${i}`));
    await tree(base, ['z/x/y/w/target']);
    const result = await searchDirectories(base, 'target', { maxDirectories: 8 });
    expect(result.entries.map((e) => e.relativePath)).toEqual(['z/x/y/w/target']);
  });
});

describe('search completeness', () => {
  it('proves unique leaf only for an entirely read search scope', async () => {
    const clean = path.join(root, 'clean'); await mkdir(path.join(clean, 'deep', 'leaf'), { recursive: true });
    const result = await searchDirectories(clean, 'EAF');
    expect(result).toMatchObject({ complete: true, incompleteReasons: [] });
    expect(result.entries.map(e => e.relativePath)).toEqual(['deep/leaf']);
  });
  it.each([{ maxDirectories: 1 }, { maxResults: 1 }, { timeoutMs: 0 }])('reports incomplete for bound %j', async (options) => {
    const result = await searchDirectories(root, 'dir', options);
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons.length).toBeGreaterThan(0);
  });
  it('includes a matching directory symlink without following a cycle', async () => {
    await symlink(root, path.join(root, 'loop'));
    const result = await searchDirectories(root, 'loop');
    expect(result.entries.map(e => e.relativePath)).toEqual(['loop']);
    expect(result.incompleteReasons).toContain('symlink');
  });
});

describe('folders the system guards', () => {
  it('matches a guarded folder but does not search inside it, saying so', async () => {
    await mkdir(path.join(root, 'Documents', 'project'), { recursive: true });
    await mkdir(path.join(root, 'work', 'project'), { recursive: true });
    useProtectedFolders(createProtectedFolders([path.join(root, 'Documents')]));
    const result = await searchDirectories(root, 'o');
    expect(result.entries.map((e) => e.relativePath)).toEqual(expect.arrayContaining(['Documents', 'work/project']));
    expect(result.entries.map((e) => e.relativePath)).not.toContain('Documents/project');
    expect(result.incompleteReasons).toContain('protected');
  });

  it('searches inside a guarded folder when the search starts there', async () => {
    await mkdir(path.join(root, 'Documents', 'project'), { recursive: true });
    useProtectedFolders(createProtectedFolders([path.join(root, 'Documents')]));
    const result = await searchDirectories(path.join(root, 'Documents'), 'proj');
    expect(result).toMatchObject({ complete: true, entries: [{ relativePath: 'project' }] });
  });

  it('answers PERMISSION_PENDING with the folder while the system is still asking', async () => {
    const documents = path.join(root, 'Documents');
    await mkdir(documents);
    const asking: ProtectedFolders = { folderOf: (target) => (target.startsWith(documents) ? documents : null), read: async (target, read) => { if (target.startsWith(documents)) throw new PermissionPending(documents); return read(); }, ensure: async (target) => { if (target.startsWith(documents)) throw new PermissionPending(documents); } };
    useProtectedFolders(asking);
    await expect(listDirectory(documents)).rejects.toMatchObject({ code: 'PERMISSION_PENDING', folder: documents });
    await expect(searchDirectories(documents, 'x')).rejects.toMatchObject({ code: 'PERMISSION_PENDING', folder: documents });
    await expect(listDirectory(root)).resolves.toMatchObject({ path: root });
  });
});
