import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agyRuntime } from '../src/runtimes/agy.js';
import { claudeCodeRuntime } from '../src/runtimes/claude-code.js';
import { codexCliRuntime } from '../src/runtimes/codex-cli.js';

// docs/reference/cli-version-alignment(.en).md lists every launch screen
// in the drivers' catalogs (ADR 0046): a screen added to a driver is
// added there too, in both languages, with the version it was verified on.

const DOCS = path.join(import.meta.dirname, '..', '..', 'docs', 'reference');
const docs = ['cli-version-alignment.md', 'cli-version-alignment.en.md'].map((name) => ({ name, text: readFileSync(path.join(DOCS, name), 'utf8') }));
const specs = [claudeCodeRuntime, codexCliRuntime, agyRuntime].flatMap((driver) => driver.launchScreens ?? []);

describe('the launch-screen catalog in the CLI version alignment', () => {
  it.each(docs)('$name has a row for every screen, with its verified version', ({ text }) => {
    for (const spec of specs) {
      const row = text.split('\n').find((line) => line.startsWith(`| \`${spec.id}\` |`));
      expect(row, spec.id).toBeDefined();
      expect(row, spec.id).toContain(spec.verified);
    }
  });

  it.each(docs)('$name lists no screen the drivers no longer have', ({ text }) => {
    const ids = new Set(specs.map((spec) => spec.id));
    const listed = [...text.matchAll(/^\| `([a-z]+\.[a-z_]+)` \|/gm)].map((match) => match[1]!);
    expect(listed.length).toBeGreaterThan(0);
    for (const id of listed) expect(ids, id).toContain(id);
  });
});
