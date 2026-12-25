// Walking source files and reading what they import, for the checks here and
// the web app's (web/scripts/check-*.mjs). In api/ rather than scripts/lib:
// the public release carries api/ with its checks, and little of scripts/.
import { readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Every import, re-export and import() in a file, types included: the
 * specifier is in the group that matched (importSpec).
 */
export const IMPORT_RE = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm;
export const importSpec = (match) => match[1] ?? match[2] ?? match[3];

/**
 * The files under `root` with one of `extensions` ('ts', 'vue', …), sorted;
 * never a .d.ts. What else a check leaves out is its own to say: `skipDir`
 * (a folder's name, and the folder it is in) and `skipFile` (a file's name).
 */
export function sourceFiles(root, { extensions, skipDir = () => false, skipFile = () => false }) {
  const files = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!skipDir(entry.name, dir)) walk(full); }
      else if (extensions.includes(path.extname(entry.name).slice(1)) && !entry.name.endsWith('.d.ts') && !skipFile(entry.name)) files.push(full);
    }
  })(root);
  return files.sort();
}

/** A web spec or test: what the rules on the app's own code leave out. */
export const isSpec = (name) => /\.(spec|test)\.ts$/.test(name);
