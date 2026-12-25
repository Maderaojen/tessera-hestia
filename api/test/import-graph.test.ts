import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs script, no declarations
import { IMPORT_RE, importSpec } from '../scripts/source-files.mjs';

// api/src's shape, measured, and only allowed to get better
// (the 2026-10-23 architecture review, B-01, B-43). import-graph.baseline.json lists what is there
// today: the pairs of modules that import each other, and the files still
// loose at the top of src/. A new pair or a new loose file fails; so does a
// listed one that is gone (take it out of the baseline in the same commit).
//
// A module is a folder under src/ (a loose file is one of its own,
// `@name`); a folder's wiring.ts is a node of its own (`<folder>/wiring`),
// as it is the composition root that joins that folder to the rest (a
// folder's own imports of its wiring don't count).

const SRC = path.resolve(import.meta.dirname, '..', 'src');
const BASELINE = JSON.parse(readFileSync(path.join(import.meta.dirname, 'import-graph.baseline.json'), 'utf8')) as {
  cycles: string[];
  looseFiles: string[];
};
// Where the API starts and is put together, and its settings: always at the top.
const TOP_LEVEL = ['config.ts', 'main.ts', 'server.ts'];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return sources(file);
    return file.endsWith('.ts') && !file.endsWith('.test.ts') ? [file] : [];
  });
}

function moduleOf(rel: string): string {
  const parts = rel.split('/');
  if (parts.length === 1) return `@${parts[0]!.replace(/\.ts$/, '')}`;
  if (parts.length === 2 && parts[1] === 'wiring.ts') return `${parts[0]}/wiring`;
  return parts[0]!;
}


/** Each module's imports of another, with the file and specifier that make it. */
function moduleEdges(): Map<string, string[]> {
  const edges = new Map<string, string[]>();
  for (const file of sources(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    for (const match of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
      const spec = importSpec(match);
      if (!spec.startsWith('.')) continue;
      const target = path.relative(SRC, path.resolve(path.dirname(file), spec)).split(path.sep).join('/').replace(/\.js$/, '.ts');
      if (target.startsWith('..')) continue;
      const from = moduleOf(rel);
      const to = moduleOf(target);
      // A folder and its own wiring are one domain.
      if (from.split('/')[0] === to.split('/')[0]) continue;
      const key = `${from} -> ${to}`;
      edges.set(key, [...(edges.get(key) ?? []), `${rel}: ${spec}`]);
    }
  }
  return edges;
}

describe("api/src's import graph", () => {
  it('has no pair of modules importing each other beyond the baseline, and every baseline pair is still there', () => {
    const edges = moduleEdges();
    const cycles = new Map<string, string[]>();
    for (const [key, where] of edges) {
      const [from, to] = key.split(' -> ') as [string, string];
      const back = edges.get(`${to} -> ${from}`);
      if (from < to && back) cycles.set(`${from} <-> ${to}`, [...where, '--', ...back]);
    }
    const added = [...cycles.keys()].filter((pair) => !BASELINE.cycles.includes(pair)).map((pair) => `${pair}\n  ${cycles.get(pair)!.join('\n  ')}`);
    const gone = BASELINE.cycles.filter((pair) => !cycles.has(pair));
    expect(added, 'new two-way imports: break them with a port instead').toEqual([]);
    expect(gone, 'gone: take them out of import-graph.baseline.json').toEqual([]);
  });

  it('gets no new loose files at the top of src/, and every listed one is still there', () => {
    const loose = readdirSync(SRC).filter((name) => name.endsWith('.ts') && !TOP_LEVEL.includes(name)).sort();
    expect(loose.filter((name) => !BASELINE.looseFiles.includes(name)), 'new loose files: put them in a domain folder').toEqual([]);
    expect(BASELINE.looseFiles.filter((name) => !loose.includes(name)), 'gone: take them out of import-graph.baseline.json').toEqual([]);
  });
});
