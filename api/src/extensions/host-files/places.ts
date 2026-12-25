import type { Dirent } from 'node:fs';
import { opendir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { HostFilePlace, HostFilePlaces } from '../../contract/hostFiles.js';
import type { ModuleDeniedTier as DeniedTier } from '../../module-host/types.js';

// The starting places of the app's 所有檔案 (GET /host-files/places;
// docs/specs/folders.md 「所有檔案」): the home folder, its Downloads, and
// each disk mounted where the platform mounts them (host-platform's
// `places.mountRoots`: macOS /Volumes; Linux /media/<user>,
// /run/media/<user>, /mnt). Only names and paths, nothing inside them:
// a stat of ~/Downloads, and one level of each mount root, which macOS
// asks no question for (its protected folders guard what is in them).
// A disk is a real folder there (not a symlink: macOS's startup disk is
// one, to /), not hidden, not on the denied list. What can't be read is
// left out, never an error. Each look (Downloads, a mount root) runs as
// a `step`: the router's, under the reads' concurrency gate with a time
// limit, so a stuck /mnt (a network disk not answering) holds one thread
// at most and is left out; the other places still come back.

/** The file calls the places make (tests: a slow one). */
export type PlacesFs = {
  opendir(target: string): Promise<AsyncIterable<Dirent>>;
  stat(target: string): Promise<{ isDirectory(): boolean }>;
};

/** Runs one place's look; null when it had no slot or took too long (it is left out). */
export type PlaceStep = <T>(place: string, work: () => Promise<T>) => Promise<T | null>;

export type PlacesSource = {
  home: string;
  mountRoots: readonly string[];
  denied: (target: string) => Promise<DeniedTier | null>;
  max: number;
  fs?: PlacesFs;
  step?: PlaceStep;
};

const nodeFs: PlacesFs = { opendir: (target) => opendir(target), stat: (target) => stat(target) };
const unguarded: PlaceStep = (_place, work) => work();

async function isFolder(fs: PlacesFs, target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function disksIn(fs: PlacesFs, root: string, source: PlacesSource, room: number): Promise<HostFilePlace[]> {
  const found: HostFilePlace[] = [];
  if (room <= 0) return found;
  let dir;
  try {
    dir = await fs.opendir(root);
  } catch {
    return found;
  }
  try {
    for await (const entry of dir) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const at = path.join(root, entry.name);
      if (await source.denied(at)) continue;
      found.push({ kind: 'volume', path: at, name: entry.name });
      if (found.length >= room) break;
    }
  } catch {
    // What was read so far.
  }
  return found.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export async function listPlaces(source: PlacesSource): Promise<HostFilePlaces> {
  const places: HostFilePlace[] = [{ kind: 'home', path: source.home, name: path.basename(source.home) || source.home }];
  const fs = source.fs ?? nodeFs;
  const step = source.step ?? unguarded;
  const downloads = path.join(source.home, 'Downloads');
  // At once, each in its own step: one stuck place doesn't hold up the rest.
  const [hasDownloads, roots] = await Promise.all([
    step(downloads, () => isFolder(fs, downloads)),
    Promise.all(source.mountRoots.map((root) => step(root, () => disksIn(fs, root, source, source.max)))),
  ]);
  if (hasDownloads === true) places.push({ kind: 'downloads', path: downloads, name: 'Downloads' });
  const seen = new Set(places.map((place) => place.path));
  let disks = 0;
  for (const found of roots) {
    for (const disk of found ?? []) {
      if (disks >= source.max) break;
      if (seen.has(disk.path)) continue;
      seen.add(disk.path);
      places.push(disk);
      disks += 1;
    }
  }
  return { home: source.home, places };
}
