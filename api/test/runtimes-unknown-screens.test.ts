import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { keepUnknownScreen, UNKNOWN_SCREENS_KEPT } from '../src/runtimes/unknown-screens.js';

// A screen the app didn't recognise is kept for a new capture (ADR 0046 決策 7).
describe('keepUnknownScreen', () => {
  it('keeps each distinct screen once, named by when, which CLI and its hash', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'unknown-screens-'));
    const first = await keepUnknownScreen({ runtimeId: 'codex-cli', pane: 'a new menu\n› 1. Go', dir, now: new Date('2026-10-27T01:02:03Z') });
    expect(path.basename(first!)).toMatch(/^2026-10-27T01-02-03-000Z-codex-cli-[0-9a-f]{12}\.txt$/);
    expect(await readFile(first!, 'utf8')).toBe('a new menu\n› 1. Go');
    expect(await keepUnknownScreen({ runtimeId: 'codex-cli', pane: 'a new menu\n› 1. Go', dir })).toBe(first);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it(`keeps the latest ${UNKNOWN_SCREENS_KEPT}`, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'unknown-screens-'));
    for (let i = 0; i < UNKNOWN_SCREENS_KEPT + 3; i++) {
      await keepUnknownScreen({ runtimeId: 'agy', pane: `screen ${i}`, dir, now: new Date(Date.UTC(2026, 9, 27, 0, 0, i)) });
    }
    const names = (await readdir(dir)).sort();
    expect(names).toHaveLength(UNKNOWN_SCREENS_KEPT);
    expect(names[0]).toMatch(/^2026-10-27T00-00-03/);
  });
});
