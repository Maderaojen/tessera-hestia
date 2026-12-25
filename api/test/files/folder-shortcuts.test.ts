import { describe, expect, it } from 'vitest';
import type { JsonFileStore } from '@maderaojen/json-file-store';
import { FOLDER_FREQUENT_MAX, FOLDER_PINS_MAX } from '../../src/contract/fs.js';
import { createFolderShortcuts, frecencyWeight, pinPathOf, withPin, type FolderShortcutsDeps, type PinsFile, type ShortcutSession } from '../../src/files/folder-shortcuts.js';

// files/folder-shortcuts.ts: the pins kept on the host and the folders
// sessions ran in most, with a fake disk, sessions and pins' file.

const NOW = Date.parse('2026-11-17T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;

function memoryPins(initial: string[] = []): JsonFileStore<PinsFile> & { saved: PinsFile[] } {
  let value: PinsFile = { version: 1, pins: initial };
  const saved: PinsFile[] = [];
  return { saved, load: async () => value, save: async (next) => { value = next; saved.push(next); }, queued: () => 0, reset: () => {} };
}

function fake(over: Partial<FolderShortcutsDeps> & { sessions?: () => Promise<readonly ShortcutSession[]> } = {}) {
  const folders = new Set(['/w/app', '/w/api', '/w/docs', '/w/old', '/Volumes/USB/stuff', '/w/link-target']);
  const deps: FolderShortcutsDeps = {
    sessions: async () => [],
    pins: memoryPins(),
    isFolder: async (target) => (target.startsWith('/Users/me/Documents') ? null : folders.has(target)),
    realpath: async (target) => (target === '/link' ? '/w/link-target' : folders.has(target) ? target : null),
    marks: async (list) => new Map(list.filter((folder) => folder === '/w/app').map((folder) => [folder, { repo: {} }])),
    now: () => NOW,
    ...over,
  };
  return { deps, service: createFolderShortcuts(deps) };
}

describe('frecency', () => {
  it('counts a use by how lately it was (zoxide)', () => {
    expect(frecencyWeight(10 * 60_000)).toBe(4);
    expect(frecencyWeight(5 * HOUR)).toBe(2);
    expect(frecencyWeight(3 * 24 * HOUR)).toBe(0.5);
    expect(frecencyWeight(30 * 24 * HOUR)).toBe(0.25);
  });

  it('ranks the folders sessions ran in by how often and how lately, a folder once, gone ones and pins left out', async () => {
    const { service } = fake({
      pins: memoryPins(['/w/docs']),
      sessions: async () => [
        // api: once, just now (4). app: three times last week (1.5) and once yesterday-ish (2) = 3.5.
        { cwd: '/w/api', lastAt: ago(5 * 60_000) },
        { cwd: '/w/app', lastAt: ago(3 * 24 * HOUR) },
        { cwd: '/w/app/', lastAt: ago(4 * 24 * HOUR) },
        { cwd: '/w/app', lastAt: ago(5 * 24 * HOUR) },
        { cwd: '/w/app', lastAt: ago(20 * HOUR) },
        // old: many, long ago (5 × 0.25 = 1.25).
        ...Array.from({ length: 5 }, () => ({ cwd: '/w/old', lastAt: ago(90 * 24 * HOUR) })),
        // Gone from the disk; pinned; not absolute.
        { cwd: '/w/gone', lastAt: ago(60_000) },
        { cwd: '/w/docs', lastAt: ago(60_000) },
        { cwd: 'relative', lastAt: ago(60_000) },
      ],
    });
    const found = await service.shortcuts();
    expect(found.frequent.map((entry) => entry.path)).toEqual(['/w/api', '/w/app', '/w/old']);
    expect(found.frequent[1]).toEqual({ path: '/w/app', name: 'app', marks: { repo: {} }, lastAt: '2026-11-16T16:00:00.000Z' });
    expect(found.frequent[0]!.lastAt).toBe('2026-11-17T11:55:00.000Z');
    expect(found.pins).toEqual([{ path: '/w/docs', name: 'docs' }]);
  });

  it('takes a symlink to a folder as that folder, shown by the path used last', async () => {
    const { service } = fake({
      sessions: async () => [
        { cwd: '/w/link-target', lastAt: ago(2 * HOUR) },
        { cwd: '/link', lastAt: ago(60_000) },
      ],
      isFolder: async () => true,
    });
    expect((await service.shortcuts()).frequent.map((entry) => entry.path)).toEqual(['/link']);
  });

  it('keeps a folder the system guards without looking at it, and at most FOLDER_FREQUENT_MAX', async () => {
    const many = Array.from({ length: FOLDER_FREQUENT_MAX + 4 }, (_, index) => ({ cwd: `/Users/me/Documents/p${index}`, lastAt: ago(index * HOUR) }));
    const { service } = fake({ sessions: async () => many });
    const found = await service.shortcuts();
    expect(found.frequent).toHaveLength(FOLDER_FREQUENT_MAX);
    expect(found.frequent[0]!.path).toBe('/Users/me/Documents/p0');
  });

  it('lists nothing when the sessions can\'t be read', async () => {
    const { service } = fake({ sessions: async () => { throw new Error('nope'); } });
    expect(await service.shortcuts()).toEqual({ pins: [], frequent: [] });
  });
});

describe('pins', () => {
  it('reads a pin\'s path: absolute, cleaned, else none', () => {
    expect(pinPathOf('/w/app/')).toBe('/w/app');
    expect(pinPathOf('/w/./app/../api')).toBe('/w/api');
    expect(pinPathOf('/')).toBe('/');
    expect(pinPathOf('w/app')).toBeNull();
    expect(pinPathOf('/w/\0')).toBeNull();
    expect(pinPathOf(3)).toBeNull();
  });

  it('puts a pin before another, else last; moving one already pinned', () => {
    expect(withPin(['/a', '/b'], '/c', null)).toEqual(['/a', '/b', '/c']);
    expect(withPin(['/a', '/b'], '/c', '/a')).toEqual(['/c', '/a', '/b']);
    expect(withPin(['/a', '/b', '/c'], '/c', '/a')).toEqual(['/c', '/a', '/b']);
    expect(withPin(['/a', '/b', '/c'], '/a', null)).toEqual(['/b', '/c', '/a']);
    expect(withPin(['/a', '/b'], '/a', '/gone')).toEqual(['/b', '/a']);
  });

  it('pins a folder, moves it, unpins it — each kept in the file and answered with the shortcuts', async () => {
    const pins = memoryPins();
    const { service } = fake({ pins });
    expect((await service.pin('/w/app', null)).pins.map((entry) => entry.path)).toEqual(['/w/app']);
    await service.pin('/w/api', null);
    expect((await service.pin('/w/api', '/w/app')).pins.map((entry) => entry.path)).toEqual(['/w/api', '/w/app']);
    expect((await service.unpin('/w/api')).pins.map((entry) => entry.path)).toEqual(['/w/app']);
    expect(pins.saved.at(-1)).toEqual({ version: 1, pins: ['/w/app'] });
  });

  it('doesn\'t pin what isn\'t a folder, nor past the limit; a pin gone since stays, missing', async () => {
    const full = Array.from({ length: FOLDER_PINS_MAX }, (_, index) => `/w/p${index}`);
    const { service } = fake({ pins: memoryPins(full) });
    await expect(service.pin('/w/app', null)).rejects.toThrow(/at most/);
    // Moving one already pinned is fine at the limit.
    expect((await service.pin('/w/p3', '/w/p0')).pins[0]!.path).toBe('/w/p3');
    const other = fake();
    await expect(other.service.pin('/w/gone', null)).rejects.toThrow(/not a folder/);
    const gone = fake({ pins: memoryPins(['/Volumes/USB/stuff', '/Volumes/Other']) });
    expect((await gone.service.shortcuts()).pins).toEqual([{ path: '/Volumes/USB/stuff', name: 'stuff' }, { path: '/Volumes/Other', name: 'Other', missing: true }]);
  });

  it('two pins at once both land', async () => {
    const pins = memoryPins();
    const { service } = fake({ pins });
    await Promise.all([service.pin('/w/app', null), service.pin('/w/api', null)]);
    expect((await pins.load()).pins).toEqual(['/w/app', '/w/api']);
  });
});
