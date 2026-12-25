import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileExists, walkFiles } from '../../src/providers/locate.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'locate-test-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('fileExists', () => {
  it('true for a file that exists', async () => {
    const file = path.join(dir, 'x.txt');
    await writeFile(file, 'hi', 'utf-8');
    expect(await fileExists(file)).toBe(true);
  });

  it('false for a missing path', async () => {
    expect(await fileExists(path.join(dir, 'missing.txt'))).toBe(false);
  });
});

describe('walkFiles', () => {
  it('recursively finds files matching the predicate, ignoring others', async () => {
    await mkdir(path.join(dir, 'sub'), { recursive: true });
    await writeFile(path.join(dir, 'rollout-a.jsonl'), '', 'utf-8');
    await writeFile(path.join(dir, 'other.txt'), '', 'utf-8');
    await writeFile(path.join(dir, 'sub', 'rollout-b.jsonl'), '', 'utf-8');

    const found = await walkFiles(dir, (name) => name.startsWith('rollout-') && name.endsWith('.jsonl'));
    const names = found.map((f) => path.basename(f)).sort();
    expect(names).toEqual(['rollout-a.jsonl', 'rollout-b.jsonl']);
  });

  it('returns an empty array when the root does not exist', async () => {
    expect(await walkFiles(path.join(dir, 'nope'), () => true)).toEqual([]);
  });
});
