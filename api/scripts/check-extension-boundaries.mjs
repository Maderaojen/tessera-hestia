#!/usr/bin/env node
// Keeps the backend's extensions apart from its core (ADR 0044). Run by
// `npm run lint`; exits 1 on any problem.
//
// Every .ts file under src/ is checked, comments included, and every
// add-on module's (api/modules/<id>/, its test/ folders left out). Imports
// are `import … from`, `export … from`, `import '…'` and `import()`,
// type-only ones too, by relative path.
//
// The rules (each problem names its rule):
//
//   extensions-isolated  src/extensions/<a>/ imports nothing from
//                        src/extensions/<b>/: two extensions exchange data
//                        only through an interface of the core's.
//   core-no-extensions   Outside src/extensions/, only main.ts (where the
//                        backend is put together) imports src/extensions/.
//   extension-name       An extension's own name (NAMES below, a whole word,
//                        any case) appears only in its folder: the core
//                        doesn't know it. main.ts is exempt.
//   ports-only           A built-in module (src/extensions/<id>/) uses the
//                        core only through the ports it is handed
//                        (module-host/types.ts ModuleHost, ADR 0070), the
//                        same socket an add-on module (api/modules/) plugs
//                        into: of the core it imports only PORT_PATHS below
//                        — the host's types, the wire contract (contract/,
//                        which imports nothing) and its own text (i18n/,
//                        ADR 0034: a built-in module's text files are in the
//                        core's list, an add-on module carries its own).
//                        An add-on module (api/modules/<id>/) is held to
//                        the same list, and imports no other add-on module
//                        and no built-in one (extensions-isolated).
//   core-no-cli          Nothing outside src/cli/ imports src/cli/: the
//                        commands' terminal and words are theirs; what a
//                        server needs too lives in the core (ssh-access/,
//                        device-joining/, …).
//
// A module file is named `modules/<id>/…` in problems and in the allow list;
// a file in src/, by its path in src/.
//
// What breaks a rule today is listed in check-extension-boundaries.allow.json,
// each entry with its reason: `imports` (file, the imported file in src/,
// rule) and `text` (file, rule). The list only gets shorter: an entry that
// no longer matches anything is a problem too, to be removed.
import console from 'node:console';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { IMPORT_RE, importSpec, sourceFiles } from './source-files.mjs';

/** Extension id → the name only its folder may say. */
export const NAMES = { janus: /\bjanus\b/i };
const ASSEMBLY = new Set(['main.ts']);
/** What of the core a built-in module may import (rule ports-only): a path in src/, or a folder ending in '/'. */
export const PORT_PATHS = ['module-host/types', 'contract/', 'i18n/'];
const isPortPath = (target) => PORT_PATHS.some((allowed) => (allowed.endsWith('/') ? target.startsWith(allowed) : target === allowed));

const filesOf = (root, skipDirs = new Set()) => sourceFiles(root, { extensions: ['ts', 'json'], skipDir: (name) => skipDirs.has(name) });

const posix = (file) => file.split(path.sep).join('/');
const importsOf = (source) => [...source.matchAll(IMPORT_RE)].map(importSpec).filter((spec) => spec.startsWith('.'));

/** The extension a path in src/ belongs to, or null for the core. */
export function extensionOf(relative) {
  const parts = relative.split('/');
  return parts[0] === 'extensions' && parts.length > 2 ? parts[1] : null;
}

/** Every rule broken in src/ (and, given, the add-on modules' folder), before the allow list. */
export function findViolations(src, modules) {
  const imports = [];
  const text = [];
  const add = (seen, entry) => {
    const key = `${entry.rule} ${entry.imports}`;
    if (seen.has(key)) return;
    seen.add(key);
    imports.push(entry);
  };
  for (const file of filesOf(src)) {
    const relative = posix(path.relative(src, file));
    const owner = extensionOf(relative);
    const source = readFileSync(file, 'utf8');
    if (relative.endsWith('.ts')) {
      const seen = new Set();
      for (const spec of importsOf(source)) {
        const target = posix(path.relative(src, path.resolve(path.dirname(file), spec))).replace(/\.(js|ts)$/, '');
        if (target.startsWith('..')) continue;
        if (target.startsWith('cli/') && !relative.startsWith('cli/')) {
          add(seen, { file: relative, imports: target, rule: 'core-no-cli' });
          continue;
        }
        const into = extensionOf(target);
        if (owner && !into && !isPortPath(target)) {
          add(seen, { file: relative, imports: target, rule: 'ports-only' });
          continue;
        }
        if (!into || into === owner) continue;
        const rule = owner ? 'extensions-isolated' : 'core-no-extensions';
        if (rule === 'core-no-extensions' && ASSEMBLY.has(relative)) continue;
        add(seen, { file: relative, imports: target, rule });
      }
    }
    if (ASSEMBLY.has(relative)) continue;
    for (const [id, name] of Object.entries(NAMES)) {
      if (owner !== id && name.test(source)) text.push({ file: relative, rule: 'extension-name', name: id });
    }
  }
  if (modules && existsSync(modules)) {
    for (const file of filesOf(modules, new Set(['test', 'node_modules']))) {
      if (!file.endsWith('.ts')) continue;
      const relative = `modules/${posix(path.relative(modules, file))}`;
      const own = relative.split('/')[1];
      const seen = new Set();
      for (const spec of importsOf(readFileSync(file, 'utf8'))) {
        const resolved = path.resolve(path.dirname(file), spec);
        const inModules = posix(path.relative(modules, resolved));
        if (!inModules.startsWith('..')) {
          // Its own folder, or another add-on module's.
          if (inModules.split('/')[0] !== own) add(seen, { file: relative, imports: `modules/${inModules.replace(/\.(js|ts)$/, '')}`, rule: 'extensions-isolated' });
          continue;
        }
        const target = posix(path.relative(src, resolved)).replace(/\.(js|ts)$/, '');
        if (target.startsWith('..')) continue;
        if (target.startsWith('cli/')) add(seen, { file: relative, imports: target, rule: 'core-no-cli' });
        else if (extensionOf(target)) add(seen, { file: relative, imports: target, rule: 'extensions-isolated' });
        else if (!isPortPath(target)) add(seen, { file: relative, imports: target, rule: 'ports-only' });
      }
    }
  }
  return { imports, text };
}

const importKey = (entry) => `${entry.rule} ${entry.file} → ${entry.imports}`;
const textKey = (entry) => `${entry.rule} ${entry.file} (${entry.name})`;

/** Every problem: a violation not in the allow list, or an allow entry that matches nothing. */
export function checkExtensionBoundaries(src, allow = { imports: [], text: [] }, modules = undefined) {
  const found = findViolations(src, modules);
  const problems = [];
  const allowedImports = new Set((allow.imports ?? []).map(importKey));
  const allowedText = new Set((allow.text ?? []).map(textKey));
  const foundImports = new Set(found.imports.map(importKey));
  const foundText = new Set(found.text.map(textKey));
  for (const key of foundImports) if (!allowedImports.has(key)) problems.push(key);
  for (const key of foundText) if (!allowedText.has(key)) problems.push(key);
  // An entry about an extension that isn't there (taken out, as
  // check-extension-removal does) matches nothing, and isn't stale for it.
  const present = (entry) => {
    const extension = /^extensions\/([^/]+)\//.exec(entry.file);
    return !extension || existsSync(path.join(src, 'extensions', extension[1]));
  };
  for (const entry of allow.imports ?? []) if (present(entry) && !foundImports.has(importKey(entry))) problems.push(`stale allow entry (remove it): ${importKey(entry)}`);
  for (const entry of allow.text ?? []) if (present(entry) && !foundText.has(textKey(entry))) problems.push(`stale allow entry (remove it): ${textKey(entry)}`);
  return { problems, allowed: allowedImports.size + allowedText.size };
}

if (import.meta.url.startsWith('file:') && process.argv[1] === fileURLToPath(import.meta.url)) {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const modules = fileURLToPath(new URL('../modules/', import.meta.url));
  const allowFile = fileURLToPath(new URL('./check-extension-boundaries.allow.json', import.meta.url));
  const allow = existsSync(allowFile) && statSync(allowFile).size ? JSON.parse(readFileSync(allowFile, 'utf8')) : {};
  const { problems, allowed } = checkExtensionBoundaries(src, allow, modules);
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`${problems.length} problem(s). The rules are at the top of scripts/check-extension-boundaries.mjs (ADR 0044, ADR 0070).`);
    process.exitCode = 1;
  } else {
    console.log(`Extension boundaries: nothing new; ${allowed} known exception(s) left in check-extension-boundaries.allow.json.`);
  }
}
