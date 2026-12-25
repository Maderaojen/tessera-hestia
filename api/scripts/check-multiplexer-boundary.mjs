#!/usr/bin/env node
// Keeps the terminal multiplexer behind its interface (ADR 0079). Run by
// `npm run lint`; exits 1 on any problem.
//
// Every .ts file under src/ and the add-on modules (api/modules/<id>/, their
// test/ folders left out) is checked, comments included.
//
//   multiplexer-internals  Outside src/multiplexer/, only its index.ts and
//                          records/types.ts are imported: never an implementation
//                          (multiplexer/tmux/, multiplexer/memory/) or its
//                          registry.
//   tmux-exec              Outside src/multiplexer/tmux/, nothing runs tmux
//                          itself (execFile/spawn/runProgram of 'tmux', or an argv that
//                          starts with it).
//
// What breaks a rule today is in check-multiplexer-boundary.allow.json, each
// with its reason (file, rule). The list only gets shorter: an entry that no
// longer matches anything is a problem too, to be removed.
import console from 'node:console';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { IMPORT_RE, importSpec, sourceFiles } from './source-files.mjs';

const PUBLIC = new Set(['multiplexer/index.ts', 'multiplexer/types.ts']);
const TMUX_EXEC_RE = /\b(?:execFile|execFileSync|execFileAsync|runProgram|spawn|spawnSync|exec|execSync)\s*\(\s*['"`]tmux['"`]|\[\s*['"`]tmux['"`]\s*,/;

const filesOf = (root) => sourceFiles(root, { extensions: ['ts'], skipDir: (name) => name === 'test' || name === 'node_modules' });

const posix = (file) => file.split(path.sep).join('/');

/** Every rule broken under src/ (and, given, the add-on modules' folder), before the allow list: { rule, file, detail }. */
export function findViolations(src, modules) {
  const found = [];
  const roots = [{ root: src, name: (file) => posix(path.relative(src, file)) }];
  if (modules && existsSync(modules)) roots.push({ root: modules, name: (file) => `modules/${posix(path.relative(modules, file))}` });
  for (const { root, name } of roots) {
    for (const file of filesOf(root)) {
      const relative = name(file);
      const source = readFileSync(file, 'utf8');
      const inside = relative.startsWith('multiplexer/');
      if (!inside) {
        for (const match of source.matchAll(IMPORT_RE)) {
          const spec = importSpec(match);
          if (!spec.startsWith('.')) continue;
          const target = posix(path.relative(src, path.resolve(path.dirname(file), spec))).replace(/\.js$/, '.ts');
          if (target.startsWith('multiplexer/') && !PUBLIC.has(target)) found.push({ rule: 'multiplexer-internals', file: relative, detail: target });
        }
      }
      if (!relative.startsWith('multiplexer/tmux/') && TMUX_EXEC_RE.test(source)) found.push({ rule: 'tmux-exec', file: relative, detail: 'runs tmux' });
    }
  }
  return found;
}

const key = (entry) => `${entry.rule} ${entry.file}`;

/** Every problem: a violation not in the allow list, or an allow entry that matches nothing. */
export function checkMultiplexerBoundary(src, allow = [], modules = undefined) {
  const found = findViolations(src, modules);
  const allowed = new Set(allow.map(key));
  const seen = new Set(found.map(key));
  const problems = found.filter((entry) => !allowed.has(key(entry))).map((entry) => `${key(entry)} → ${entry.detail}`);
  for (const entry of allow) if (!seen.has(key(entry))) problems.push(`stale allow entry (remove it): ${key(entry)}`);
  return { problems, allowed: allowed.size };
}

if (import.meta.url.startsWith('file:') && process.argv[1] === fileURLToPath(import.meta.url)) {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const modules = fileURLToPath(new URL('../modules/', import.meta.url));
  const allowFile = fileURLToPath(new URL('./check-multiplexer-boundary.allow.json', import.meta.url));
  const allow = existsSync(allowFile) ? JSON.parse(readFileSync(allowFile, 'utf8')) : [];
  const { problems, allowed } = checkMultiplexerBoundary(src, allow, modules);
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`${problems.length} problem(s). The rules are at the top of scripts/check-multiplexer-boundary.mjs (ADR 0079).`);
    process.exitCode = 1;
  } else {
    console.log(`Multiplexer boundary: nothing new; ${allowed} known exception(s) left in check-multiplexer-boundary.allow.json.`);
  }
}
