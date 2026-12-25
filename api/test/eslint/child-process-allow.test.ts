import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHILD_PROCESS_ALLOW } from '../../eslint/child-process-allow.js';

// The files allowed to start programs (eslint/child-process-allow.js) do
// start them, and give each one childEnv(): in the file itself, or in the
// file its env is made in (Q-T1041). The lint rule keeps everything else
// in src/ from importing node:child_process.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = (file: string) => readFileSync(path.join(root, file), 'utf8');
/**
 * Whether a listed file's extension is here: an entry in an extension's or
 * add-on module's folder (src/extensions/<id>/, modules/<id>/) whose folder
 * was taken out (check-extension-removal) has nothing to check, like
 * scripts/check-extension-boundaries.mjs's allow entries. An entry about a
 * file of an extension still here is checked as ever.
 */
function extensionPresent(file: string, exists: (at: string) => boolean = (at) => existsSync(path.join(root, at))): boolean {
  const folder = /^(src\/extensions|modules)\/([^/]+)\//.exec(file);
  return !folder || exists(`${folder[1]}/${folder[2]}`);
}
/**
 * Whether a file's source imports something that runs from child_process: a
 * value import or a dynamic import(). A type-only import (`import type`, or
 * every name `type …`) and a mention in a comment start nothing, so a file
 * left with only those leaves the list.
 */
function importsChildProcess(text: string): boolean {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  if (/\bimport\(\s*'(node:)?child_process'\s*\)/.test(code)) return true;
  return [...code.matchAll(/^import\s+([^;]*?)\s+from\s+'(?:node:)?child_process'/gm)].some(([, what = '']) => {
    if (/^type\s/.test(what)) return false;
    const names = /\{([^}]*)\}/.exec(what)?.[1] ?? '';
    const outside = what.replace(/\{[^}]*\}/, '').replace(/,/g, '').trim();
    return outside !== '' || names.split(',').map((one) => one.trim()).some((one) => one !== '' && !one.startsWith('type '));
  });
}

describe('importsChildProcess', () => {
  it('counts a value import and a dynamic import', () => {
    expect(importsChildProcess("import { spawn } from 'node:child_process';")).toBe(true);
    expect(importsChildProcess("import { spawn, type ChildProcess } from 'node:child_process';")).toBe(true);
    expect(importsChildProcess("import * as cp from 'child_process';")).toBe(true);
    expect(importsChildProcess("const { spawn } = await import('node:child_process');")).toBe(true);
  });

  it('does not count a type-only import or a comment', () => {
    expect(importsChildProcess("import type { ChildProcess } from 'node:child_process';")).toBe(false);
    expect(importsChildProcess("import { type ChildProcess } from 'node:child_process';")).toBe(false);
    expect(importsChildProcess("// was: import { spawn } from 'node:child_process';\nexport const x = 1;")).toBe(false);
    expect(importsChildProcess("/* import { spawn } from 'node:child_process'; */")).toBe(false);
    expect(importsChildProcess("subscribe('child_process', () => sampler.spawn());")).toBe(false);
  });
});

describe('extensionPresent', () => {
  it("skips an entry whose extension was taken out, keeps one still here and core files", () => {
    const here = (at: string) => at === 'src/extensions/present';
    expect(extensionPresent('src/extensions/gone/runner.ts', here)).toBe(false);
    expect(extensionPresent('modules/gone/index.ts', here)).toBe(false);
    expect(extensionPresent('src/extensions/present/runner.ts', here)).toBe(true);
    expect(extensionPresent('src/git/run.ts', here)).toBe(true);
  });
});

const present = Object.entries(CHILD_PROCESS_ALLOW).filter(([file]) => extensionPresent(file));

describe.each(present)('%s', (file, entry) => {
  it('still starts programs (or it leaves the list)', () => {
    expect(importsChildProcess(source(file))).toBe(true);
  });

  it('says why', () => {
    expect(entry.why.trim()).not.toBe('');
  });

  it("gives them childEnv()'s environment", () => {
    const from = entry.env === 'childEnv' ? file : entry.env.from;
    expect(source(from)).toContain('childEnv(');
  });
});
