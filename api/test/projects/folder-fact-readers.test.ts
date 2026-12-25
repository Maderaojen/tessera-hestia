import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The folder facts checkFolder judges on (a folder's repoTop, its
// childRepos) are read in one place on the host (docs/plans/project-roots.md
// B3「守門」): contract/folderCheck.ts decides, projects/folderFacts.ts
// gathers them for a write, files/folder-marks.ts puts them on a listing.
// Anything else reading them would be a second rule.

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const ALLOWED = ['contract/folderCheck.ts', 'projects/folderFacts.ts', 'files/folder-marks.ts'];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    return entry.isDirectory() ? files(at) : entry.name.endsWith('.ts') ? [at] : [];
  });
}

describe('who reads a folder\'s repo facts', () => {
  it('only checkFolder, the facts gatherer and the marks', () => {
    const readers = files(SRC)
      .filter((file) => /\.(?:childRepos|repoTop)\b/.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file));
    expect(readers.filter((file) => !ALLOWED.includes(file))).toEqual([]);
  });
});
