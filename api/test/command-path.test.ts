import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The real lookup: the setup file hands every other test the bare name.
const { commandPath, findProgram, forgetCommandPath, isMissingProgram } = await vi.importActual<typeof import('../src/programs/command-path.js')>('../src/programs/command-path.js');

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function program(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, '#!/bin/sh\n');
  chmodSync(file, 0o755);
  return file;
}

describe('a program run many times is found once', () => {
  it('gives the first executable on the PATH, skipping folders without it', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'command-path-'));
    dirs.push(root);
    const want = program(path.join(root, 'b'), 'tool-a');
    const notExecutable = path.join(root, 'a', 'tool-a');
    mkdirSync(path.dirname(notExecutable));
    writeFileSync(notExecutable, '');
    expect(commandPath('tool-a', [path.join(root, 'none'), path.join(root, 'a'), path.join(root, 'b'), 'relative'].join(path.delimiter))).toBe(want);
  });

  it('keeps the path it found until told to forget it, then looks again', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'command-path-'));
    dirs.push(root);
    const searchPath = [path.join(root, 'first'), path.join(root, 'second')].join(path.delimiter);
    const second = program(path.join(root, 'second'), 'tool-b');
    expect(commandPath('tool-b', searchPath)).toBe(second);
    const first = program(path.join(root, 'first'), 'tool-b');
    // A cached answer: no PATH walk on every run.
    expect(commandPath('tool-b', searchPath)).toBe(second);
    forgetCommandPath('tool-b');
    expect(commandPath('tool-b', searchPath)).toBe(first);
  });

  it('leaves a name it cannot find, or a path, as it is', () => {
    expect(commandPath('surely-not-a-program-here', '/nonexistent')).toBe('surely-not-a-program-here');
    expect(commandPath('./x/tool', '/usr/bin')).toBe('./x/tool');
    expect(isMissingProgram(Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }))).toBe(true);
    expect(isMissingProgram(new Error('exit 1'))).toBe(false);
  });
});

describe('the one lookup of a program (findProgram)', () => {
  it('gives the first program on the PATH as found, or null', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'command-path-'));
    dirs.push(root);
    mkdirSync(path.join(root, 'a', 'tool-c'), { recursive: true }); // a folder by that name is not a program
    const want = program(path.join(root, 'b'), 'tool-c');
    const searchPath = ['relative', path.join(root, 'a'), path.join(root, 'b')].join(path.delimiter);
    expect(findProgram('tool-c', searchPath)).toBe(want);
    expect(findProgram('tool-c', path.join(root, 'a'))).toBeNull();
    expect(findProgram('tool-c', '')).toBeNull();
  });

  it('takes an absolute name as itself when it is a program, and never looks up a relative path', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'command-path-'));
    dirs.push(root);
    const file = program(root, 'tool-d');
    expect(findProgram(file, '')).toBe(file);
    expect(findProgram(path.join(root, 'missing'), root)).toBeNull();
    expect(findProgram('./tool-d', root)).toBeNull();
  });
});
