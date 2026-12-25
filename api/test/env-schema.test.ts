import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECRET_ENV_NAMES } from '../src/programs/child-env.js';
import { ENV_VARS, type EnvVarKind } from '../src/env/schema.js';

// src/env/schema.ts is the list of Hestia's environment variables. This
// holds the code that reads them, .env.example, install.sh and release.sh
// to it, so a variable is never added (or dropped) in only one place.

const API_DIR = path.resolve(import.meta.dirname, '..');
const REPO_DIR = path.resolve(API_DIR, '..');
// Not in the public copy of the backend.
const RELEASE_SH = path.join(REPO_DIR, 'scripts', 'release.sh');
const OWN_NAME = /\b(?:HESTIA|AUTH)_[A-Z0-9_]+\b/g;

function files(dir: string, keep: (file: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return name === 'locales' || name === 'prompts' ? [] : files(file, keep);
    return keep(file) ? [file] : [];
  });
}

const named = (kinds: EnvVarKind[]) => new Set(ENV_VARS.filter((entry) => kinds.includes(entry.kind)).map((entry) => entry.name));
const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

describe('the environment variable list (src/env/schema.ts)', () => {
  it('names each variable once', () => {
    const names = ENV_VARS.map((entry) => entry.name);
    expect(names.length).toBe(new Set(names).size);
  });

  it('lists every HESTIA_* and AUTH_* name the API, its scripts and the installer use', () => {
    const sources = [
      ...files(path.join(API_DIR, 'src'), (file) => file.endsWith('.ts')),
      ...files(path.join(API_DIR, 'scripts'), (file) => /\.(ts|sh)$/.test(file) && !file.includes(`${path.sep}i18n${path.sep}`)),
    ];
    const used = sources.flatMap((file) => readFileSync(file, 'utf8').match(OWN_NAME) ?? []);
    const listed = new Set(ENV_VARS.map((entry) => entry.name));
    expect(sorted(used).filter((name) => !listed.has(name))).toEqual([]);
  });

  it('matches .env.example: every .env variable explained there, nothing there it does not list', () => {
    const example = readFileSync(path.join(API_DIR, '.env.example'), 'utf8');
    const keys = [...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]!);
    expect(sorted(keys)).toEqual(sorted(named(['install', 'optional'])));
  });

  it('matches what install.sh writes into .env', () => {
    const script = readFileSync(path.join(API_DIR, 'scripts', 'install.sh'), 'utf8');
    const settings = /^settings=\(([\s\S]*?)\)$/m.exec(script)?.[1] ?? '';
    const extra = [...script.matchAll(/write-env\.js" "\$ENV_FILE" ((?:[A-Z][A-Z0-9_]*="[^"]*" ?)+)/g)].map((match) => match[1]!);
    const written = [settings, ...extra].flatMap((text) => [...text.matchAll(/\b([A-Z][A-Z0-9_]*)=/g)].map((match) => match[1]!));
    // The password goes in on stdin; write-env.js stores its hash.
    if (script.includes('write-env.js" "$ENV_FILE" --password-stdin')) written.push('AUTH_PASSWORD_HASH');
    expect(sorted(written)).toEqual(sorted(named(['install'])));
  });

  // A pane of a Hestia tmux carries the dev backend's .env; release.sh
  // clears it so the production command reads production's. The secrets
  // never reach a pane (programs/child-env.ts), so they need no clearing.
  it.skipIf(!existsSync(RELEASE_SH))("is cleared from release.sh's environment, apart from the secrets panes never get", () => {
    const release = readFileSync(RELEASE_SH, 'utf8');
    const cleared = new Set((/^CLEARED_VARS=\(([\s\S]*?)\)$/m.exec(release)?.[1] ?? '').split(/\s+/).filter(Boolean));
    const secrets = new Set<string>(SECRET_ENV_NAMES);
    const missing = sorted(named(['install'])).filter((name) => !cleared.has(name) && !secrets.has(name));
    expect(missing).toEqual([]);
  });
});
