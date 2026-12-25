import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isMainModule } from '../src/programs/entry-point.js';

// A hook Claude Code runs through rollout's `current` symlink must still
// see itself as the program it was started as (Q-T1556).
describe('isMainModule', () => {
  let dir: string;
  let script: string;
  let linked: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-entry-')));
    mkdirSync(path.join(dir, 'releases', 'abc'), { recursive: true });
    script = path.join(dir, 'releases', 'abc', 'hook.js');
    writeFileSync(script, '');
    symlinkSync(path.join(dir, 'releases', 'abc'), path.join(dir, 'current'));
    linked = path.join(dir, 'current', 'hook.js');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // Node gives import.meta.url as the file's real path.
  const metaUrl = () => pathToFileURL(script).href;

  it('is the main module when started through a symlinked folder', () => {
    expect(isMainModule(metaUrl(), linked)).toBe(true);
  });

  it('is the main module when started by its real path', () => {
    expect(isMainModule(metaUrl(), script)).toBe(true);
  });

  it('is not when another file was started, or none, or the path is gone', () => {
    const other = path.join(dir, 'releases', 'abc', 'other.js');
    writeFileSync(other, '');
    expect(isMainModule(metaUrl(), other)).toBe(false);
    expect(isMainModule(metaUrl(), undefined)).toBe(false);
    expect(isMainModule(metaUrl(), path.join(dir, 'missing.js'))).toBe(false);
  });
});
