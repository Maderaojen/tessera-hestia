import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_FRONTEND_ORIGIN } from '../src/config.js';

// scripts/install.sh's path helpers, run for real in bash against a temp
// HOME (never the real one). Only the helper functions are sourced; the
// script's install steps never run.
const API_DIR = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(API_DIR, 'scripts', 'install.sh');
const BUILT = existsSync(path.join(API_DIR, 'dist', 'src', 'config.js'));
const BUILT_SCRIPTS = existsSync(path.join(API_DIR, 'dist', 'scripts', 'install-config.js'));
// What the script prints comes from scripts/i18n (msg.sh), sourced as the script does; no
// LANG in these runs, so it is the Chinese.
const I18N_DIR = path.join(API_DIR, 'scripts', 'i18n');
const MESSAGES = `HESTIA_I18N_DIR='${I18N_DIR}'\n. "$HESTIA_I18N_DIR/msg.sh"\n`;

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'hestia-install-test-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function helper(call: string, env: Record<string, string> = {}): string {
  const functions = 'eval "$(sed -n \'/^default_state_dir() {/,/^}/p;/^resolved_paths() {/,/^}/p;/^local_api_url() {/,/^}/p;/^is_loopback_host() {/,/^}/p\' "$SCRIPT")"';
  const script = `set -euo pipefail\n${MESSAGES}${functions}\n${call}`;
  const base = { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, API_DIR, ENV_FILE: path.join(home, 'no.env') };
  return execFileSync('bash', ['-c', script], { env: { ...base, ...env }, encoding: 'utf8' });
}

describe('install.sh path helpers', () => {
  it('writes only a loopback HOST (the API refuses any other)', () => {
    const loopback = (host: string) => helper(`is_loopback_host '${host}' && echo yes || echo no`).trim();
    for (const host of ['127.0.0.1', '::1', 'localhost']) expect(loopback(host)).toBe('yes');
    for (const host of ['0.0.0.0', '::', '192.168.1.5', '100.64.0.7', 'fd7a::1', '']) expect(loopback(host)).toBe('no');
  });

  // An older install's .env may still hold a wildcard or other HOST; its
  // serve is looked up by this address.
  it('connects to a wildcard HOST over loopback and to anything else as given', () => {
    const url = (host: string) => helper(`local_api_url '${host}' 4791`);
    expect(url('127.0.0.1')).toBe('http://127.0.0.1:4791');
    expect(url('0.0.0.0')).toBe('http://127.0.0.1:4791');
    expect(url('::')).toBe('http://[::1]:4791');
    expect(url('fd7a::1')).toBe('http://[fd7a::1]:4791');
    expect(url('[fd7a::1]')).toBe('http://[fd7a::1]:4791');
    expect(url('100.64.0.7')).toBe('http://100.64.0.7:4791');
  });

  it('defaults to the XDG state dir', () => {
    expect(helper('default_state_dir')).toBe(path.join(home, '.config', 'madera', 'hestia'));
    expect(helper('default_state_dir', { XDG_CONFIG_HOME: path.join(home, 'xdg') })).toBe(path.join(home, 'xdg', 'madera', 'hestia'));
  });

  it('puts the family MADERA_HOME first, as config.ts does, and ignores a relative one', () => {
    const xdg = { XDG_CONFIG_HOME: path.join(home, 'xdg') };
    expect(helper('default_state_dir', { ...xdg, MADERA_HOME: path.join(home, 'm') })).toBe(path.join(home, 'm', 'hestia'));
    expect(helper('default_state_dir', { ...xdg, MADERA_HOME: 'relative' })).toBe(path.join(home, 'xdg', 'madera', 'hestia'));
  });

  describe.skipIf(!BUILT)('resolved_paths (needs npm run build)', () => {
    it('asks the built API, so a fresh install gets neutral names', () => {
      expect(helper('resolved_paths "" ""')).toBe(`${path.join(home, '.config', 'madera', 'hestia')}\nhestia-\n`);
    });

    it('reads .env, lets the given values win over it, and ignores this shell’s own variables', async () => {
      const envFile = path.join(home, '.env');
      await writeFile(envFile, `HESTIA_STATE_DIR=${path.join(home, 'from-env')}\nHESTIA_SESSION_PREFIX=fromenv-\n`);
      const shell = { ENV_FILE: envFile, HESTIA_STATE_DIR: '/ignored', HESTIA_SESSION_PREFIX: 'ignored-' };
      expect(helper('resolved_paths "" ""', shell)).toBe(`${path.join(home, 'from-env')}\nfromenv-\n`);
      expect(helper(`resolved_paths '${path.join(home, 'opt')}' second-`, shell)).toBe(`${path.join(home, 'opt')}\nsecond-\n`);
    });

    // The installer runs in the user's shell; the service later sees only
    // .env, where the install pins what it resolved here.
    it('follows MADERA_HOME from the installing shell, unless .env already pins a state dir', async () => {
      const madera = path.join(home, 'm');
      expect(helper('resolved_paths "" ""', { MADERA_HOME: madera })).toBe(`${path.join(madera, 'hestia')}\nhestia-\n`);
      const envFile = path.join(home, '.env');
      await writeFile(envFile, `HESTIA_STATE_DIR=${path.join(home, 'pinned')}\n`);
      expect(helper('resolved_paths "" ""', { MADERA_HOME: madera, ENV_FILE: envFile })).toBe(`${path.join(home, 'pinned')}\nhestia-\n`);
    });

    it('fails on a prefix tmux would misread', () => {
      expect(() => helper('resolved_paths "" "a.b" 2>/dev/null')).toThrow();
    });
  });
});

// Which frontends the install lets in: the CORS step, sourced like the
// helpers above, against a .env in the temp HOME.
async function corsChoice(envLines: string[] | null, optCors = ''): Promise<{ out: string; err: string }> {
  const pick = [
    '/^ENV_VERSION=/p', '/^note() /p', '/^warn() /p', '/^env_get() {/,/^}/p',
    '/^install_config() {/,/^}/p', '/^cors_defaults() {/,/^}/p', '/^choose_cors() {/,/^}/p',
  ].join(';');
  const envFile = path.join(home, '.env');
  const errFile = path.join(home, '.stderr');
  const script = `set -euo pipefail\n${MESSAGES}C_DIM= C_YELLOW= C_RESET=\neval "$(sed -n '${pick}' "$SCRIPT")"\nchoose_cors 2>"$ERR_FILE"`;
  if (envLines) await writeFile(envFile, `${envLines.join('\n')}\n`);
  const out = execFileSync('bash', ['-c', script], {
    env: { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, API_DIR, ENV_FILE: envFile, ERR_FILE: errFile, OPT_CORS: optCors },
    encoding: 'utf8',
  });
  return { out, err: readFileSync(errFile, 'utf8') };
}

describe.skipIf(!BUILT_SCRIPTS)('install.sh CORS step (needs npm run build)', () => {
  const OFFICIAL = DEFAULT_FRONTEND_ORIGIN;

  it('a fresh install leaves it blank: the API’s defaults, native app included', async () => {
    const { out, err } = await corsChoice(null);
    expect(out).toBe('');
    expect(err).toBe('');
  });

  it('takes an old installer’s default (the web frontend alone) back to the defaults, and says so', async () => {
    const { out, err } = await corsChoice([`CORS_ALLOWED_ORIGINS=${OFFICIAL}`]);
    expect(out).toBe('');
    expect(err).toContain('capacitor://localhost');
    expect(err).toContain('tauri://localhost');
    expect(err).toContain('http://tauri.localhost');
  });

  it('keeps that same value once this installer wrote it, warning that the app is shut out', async () => {
    const { out, err } = await corsChoice([`CORS_ALLOWED_ORIGINS=${OFFICIAL}`, 'HESTIA_ENV_VERSION=2']);
    expect(out).toBe(OFFICIAL);
    expect(err).toContain('App 會連不上');
    expect(err).toContain(`--cors-origins "${OFFICIAL},capacitor://localhost,https://localhost,tauri://localhost,http://tauri.localhost"`);
  });

  it('keeps a list someone wrote, warning only about the app origins it lacks', async () => {
    const list = `${OFFICIAL},http://localhost:5173,https://localhost`;
    const { out, err } = await corsChoice([`CORS_ALLOWED_ORIGINS=${list}`]);
    expect(out).toBe(list);
    expect(err).toContain('capacitor://localhost');
    expect(err).toContain('tauri://localhost');
    expect(err).toContain('http://tauri.localhost');

    const full = `https://mine.example,capacitor://localhost,https://localhost,tauri://localhost,http://tauri.localhost`;
    expect(await corsChoice([`CORS_ALLOWED_ORIGINS=${full}`])).toEqual({ out: full, err: '' });
  });

  it('--cors-origins wins over .env, and `default` means blank', async () => {
    expect((await corsChoice([`CORS_ALLOWED_ORIGINS=https://old.example`], 'https://new.example,capacitor://localhost,https://localhost,tauri://localhost,http://tauri.localhost')).out)
      .toBe('https://new.example,capacitor://localhost,https://localhost,tauri://localhost,http://tauri.localhost');
    expect(await corsChoice([`CORS_ALLOWED_ORIGINS=https://old.example`], 'default')).toEqual({ out: '', err: '' });
  });
});

// The --uninstall --purge guard and the install step that marks the state
// dir, sourced the same way and run only against folders under the temp
// HOME. The full --uninstall is deliberately not run: it would talk to the
// real systemd and tailscale serve.
function stateHelper(call: string): { out: string; err: string } {
  const pick = [
    '/^STATE_MARKER=/p', '/^SHARED_STATE_MARKER=/p', '/^warn() /p', '/^die() /p',
    '/^state_dir_is_ours() {/,/^}/p', '/^prepare_state_dir() {/,/^}/p', '/^canonical_dir() {/,/^}/p', '/^purge_allowed() {/,/^}/p',
  ].join(';');
  const errFile = path.join(home, '.stderr');
  const script = `set -euo pipefail\n${MESSAGES}C_YELLOW= C_RESET= C_BOLD= C_RED=\neval "$(sed -n '${pick}' "$SCRIPT")"\n{\n${call}\n} 2>"$ERR_FILE"`;
  const out = execFileSync('bash', ['-c', script], {
    env: { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, ERR_FILE: errFile },
    encoding: 'utf8',
  });
  return { out, err: readFileSync(errFile, 'utf8') };
}

function purgeVerdict(dir: string): string {
  return stateHelper(`if reason="$(purge_allowed '${dir}')"; then echo allowed; else echo "refused: $reason"; fi`).out.trim();
}

describe('install.sh --purge guard', () => {
  it('refuses /, HOME, any folder holding HOME, and any folder directly under HOME', async () => {
    await mkdir(path.join(home, 'work'), { recursive: true });
    await writeFile(path.join(home, 'work', 'registry.json'), '{}'); // even one that looks like state
    await mkdir(path.join(home, '.config'), { recursive: true });
    for (const dir of ['/', home, `${home}/`, path.dirname(home), path.join(home, 'work'), path.join(home, '.config'), path.join(home, 'not-there')]) {
      expect(purgeVerdict(dir), dir).toMatch(/^refused: /);
    }
    expect(purgeVerdict('')).toMatch(/^refused: /);
  });

  it('refuses a symlink that leads to HOME', async () => {
    await mkdir(path.join(home, '.config'), { recursive: true });
    await symlink(home, path.join(home, '.config', 'looks-fine'));
    expect(purgeVerdict(path.join(home, '.config', 'looks-fine'))).toMatch(/^refused: .*家目錄/);
  });

  it('refuses a deeper folder that does not look like a state dir', async () => {
    const dir = path.join(home, 'projects', 'important');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'thesis.tex'), 'years of work');
    expect(purgeVerdict(dir)).toMatch(/^refused: .*不是 Hestia 的狀態資料夾/);
  });

  it('allows a folder with the marker, or one that is already gone', async () => {
    const marked = path.join(home, '.config', 'madera', 'hestia');
    await mkdir(marked, { recursive: true });
    await writeFile(path.join(marked, '.hestia-state'), '');
    expect(purgeVerdict(marked)).toBe('allowed');

    expect(purgeVerdict(path.join(home, '.config', 'never-made'))).toBe('allowed');
  });

  it('refuses a folder holding API state but no marker', async () => {
    const unmarked = path.join(home, 'state', 'b');
    await mkdir(unmarked, { recursive: true });
    await writeFile(path.join(unmarked, 'registry.json'), '{}');
    await writeFile(path.join(unmarked, 'cli-token'), 'x');
    expect(purgeVerdict(unmarked)).toMatch(/^refused: .*\.hestia-state/);
  });
});

describe('install.sh state dir preparation', () => {
  it('creates a new state dir as 700 and marks it', async () => {
    const dir = path.join(home, '.config', 'madera', 'hestia');
    stateHelper(`prepare_state_dir '${dir}'`);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect(existsSync(path.join(dir, '.hestia-state'))).toBe(true);
    expect(purgeVerdict(dir)).toBe('allowed');
  });

  it('locks down an existing marked state dir, and locks down and marks an empty one', async () => {
    const existing = path.join(home, 'existing', 'state');
    await mkdir(existing, { recursive: true });
    await chmod(existing, 0o755);
    await writeFile(path.join(existing, '.hestia-state'), '');
    await writeFile(path.join(existing, 'registry.json'), '{}');
    stateHelper(`prepare_state_dir '${existing}'`);
    expect((await stat(existing)).mode & 0o777).toBe(0o700);

    const empty = path.join(home, 'empty', 'state');
    await mkdir(empty, { recursive: true });
    await chmod(empty, 0o755);
    stateHelper(`prepare_state_dir '${empty}'`);
    expect((await stat(empty)).mode & 0o777).toBe(0o700);
    expect(existsSync(path.join(empty, '.hestia-state'))).toBe(true);
  });

  it('leaves a folder with other things in it alone, warns, and keeps --purge away from it', async () => {
    const dir = path.join(home, 'shared', 'stuff');
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o755);
    await writeFile(path.join(dir, 'notes.txt'), 'mine');
    const { err } = stateHelper(`prepare_state_dir '${dir}'`);
    expect(err).toContain('不更改它的權限');
    expect((await stat(dir)).mode & 0o777).toBe(0o755);
    expect(existsSync(path.join(dir, '.hestia-state'))).toBe(false);
    // Later the API writes its state there; the folder still isn't ours.
    await writeFile(path.join(dir, 'registry.json'), '{}');
    expect(purgeVerdict(dir)).toMatch(/^refused: .*共用/);
  });
});

// Reading .env back: the same parser the service's --env-file uses, when a
// node is around; a plain last-KEY=-wins read when there is none.
function envGet(lines: string, key: string, env: Record<string, string> = {}): string {
  const envFile = path.join(home, 'read.env');
  const script = `set -euo pipefail\n${MESSAGES}eval "$(sed -n '/^env_get() {/,/^}/p' "$SCRIPT")"\nenv_get '${key}'`;
  execFileSync('bash', ['-c', `cat > '${envFile}'`], { input: lines });
  return execFileSync('bash', ['-c', script], {
    env: { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, ENV_FILE: envFile, ...env },
    encoding: 'utf8',
  });
}

describe('install.sh env_get', () => {
  const file = [
    'PLAIN=one',
    'PLAIN=two',
    'QUOTED="with spaces"',
    "SINGLE='a#b'",
    'export EXPORTED=yes',
    'COMMENTED=value # note',
    '',
  ].join('\n');

  it('reads a value as node --env-file does: quotes, export and comments included', () => {
    expect(envGet(file, 'PLAIN')).toBe('two');
    expect(envGet(file, 'QUOTED')).toBe('with spaces');
    expect(envGet(file, 'SINGLE')).toBe('a#b');
    expect(envGet(file, 'EXPORTED')).toBe('yes');
    expect(envGet(file, 'COMMENTED')).toBe('value');
    expect(envGet(file, 'MISSING')).toBe('');
  });

  it('falls back to the last KEY= line when no node can read it', () => {
    const noNode = { NODE_BIN: '/bin/false' };
    expect(envGet(file, 'PLAIN', noNode)).toBe('two');
    expect(envGet(file, 'MISSING', noNode)).toBe('');
  });
});

// The command's name in ~/.local/bin: --command-name, else .env, else hestia.
function commandName(envLines: string | null, option = ''): string {
  const envFile = path.join(home, 'name.env');
  if (envLines !== null) execFileSync('bash', ['-c', `cat > '${envFile}'`], { input: envLines });
  const pick = ['/^DEFAULT_COMMAND_NAME=/p', '/^die() /p', '/^env_get() {/,/^}/p', '/^command_name() {/,/^}/p'].join(';');
  const script = `set -euo pipefail\n${MESSAGES}C_BOLD= C_RED= C_RESET=\neval "$(sed -n '${pick}' "$SCRIPT")"\ncommand_name`;
  return execFileSync('bash', ['-c', script], {
    env: { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, ENV_FILE: envFile, OPT_COMMAND_NAME: option },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// The service's name: --service-name, else .env, else hestia-api.
function serviceUnitName(envLines: string | null, option = ''): string {
  const envFile = path.join(home, 'service.env');
  if (envLines !== null) execFileSync('bash', ['-c', `cat > '${envFile}'`], { input: envLines });
  const pick = ['/^DEFAULT_UNIT_NAME=/p', '/^env_get() {/,/^}/p', '/^service_unit_name() {/,/^}/p'].join(';');
  const script = `set -euo pipefail\neval "$(sed -n '${pick}' "$SCRIPT")"\nservice_unit_name`;
  return execFileSync('bash', ['-c', script], {
    env: { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, ENV_FILE: envFile, OPT_SERVICE_NAME: option },
    encoding: 'utf8',
  });
}

describe('install.sh --service-name', () => {
  it('is hestia-api unless named, and a re-run keeps the name .env holds', () => {
    expect(serviceUnitName(null)).toBe('hestia-api');
    expect(serviceUnitName('PORT=4792\n')).toBe('hestia-api');
    expect(serviceUnitName('HESTIA_SERVICE_NAME=hestia-dev-api\n')).toBe('hestia-dev-api');
    expect(serviceUnitName('HESTIA_SERVICE_NAME=hestia-dev-api\n', 'other')).toBe('other');
  });

  it('takes a dev install from before the name was written (command hestia-dev) as hestia-dev-api', () => {
    expect(serviceUnitName('HESTIA_COMMAND_NAME=hestia-dev\n')).toBe('hestia-dev-api');
    expect(serviceUnitName('HESTIA_COMMAND_NAME=hestia-dev\nHESTIA_SERVICE_NAME=x\n')).toBe('x');
    expect(serviceUnitName('HESTIA_COMMAND_NAME=hestia\n')).toBe('hestia-api');
  });
});

describe('install.sh --command-name', () => {
  it('is hestia unless named, and a re-run keeps the name .env holds', () => {
    expect(commandName(null)).toBe('hestia');
    expect(commandName('PORT=4792\n')).toBe('hestia');
    expect(commandName('HESTIA_COMMAND_NAME=hestia-dev\n')).toBe('hestia-dev');
    expect(commandName('HESTIA_COMMAND_NAME=hestia-dev\n', 'other')).toBe('other');
  });

  it('refuses anything but lowercase letters, digits and -', () => {
    for (const bad of ['Hestia', 'a b', '../x', 'a/b', 'a.b']) {
      expect(() => commandName(null, bad), bad).toThrow(/指令名稱/);
    }
    expect(() => commandName('HESTIA_COMMAND_NAME=../evil\n')).toThrow();
  });

  // The whole --uninstall, from a copy of the program in the temp HOME, on
  // the macOS module with stand-ins for launchctl and tailscale: it removes
  // the link .env names and leaves another backend's command alone.
  it('--uninstall removes the link of the name in .env, and only it', async () => {
    const app = path.join(home, 'app');
    await mkdir(path.join(app, 'scripts'), { recursive: true });
    await mkdir(path.join(app, 'bin'), { recursive: true });
    await writeFile(path.join(app, 'scripts', 'install.sh'), readFileSync(SCRIPT));
    await cp(path.join(API_DIR, 'scripts', 'install'), path.join(app, 'scripts', 'install'), { recursive: true });
    await cp(I18N_DIR, path.join(app, 'scripts', 'i18n'), { recursive: true });
    await writeFile(path.join(app, 'bin', 'hestia'), '#!/bin/sh\n');
    const state = path.join(home, 'state-dev');
    await mkdir(state, { recursive: true });
    await writeFile(path.join(app, '.env'), `PORT=4999\nHESTIA_STATE_DIR=${state}\nHESTIA_COMMAND_NAME=hestia-dev\n`);
    const bin = path.join(home, '.local', 'bin');
    await mkdir(bin, { recursive: true });
    await symlink(path.join(app, 'bin', 'hestia'), path.join(bin, 'hestia-dev'));
    const other = path.join(home, 'other', 'bin', 'hestia');
    await mkdir(path.dirname(other), { recursive: true });
    await writeFile(other, '#!/bin/sh\n');
    await symlink(other, path.join(bin, 'hestia'));
    const PATH = await stubPath({ launchctl: 'exit 0', tailscale: 'echo "{}"' });
    const out = execFileSync('bash', [path.join(app, 'scripts', 'install.sh'), '--uninstall'], {
      env: { PATH, HOME: home, TMPDIR: home, HESTIA_INSTALL_PLATFORM: 'Darwin' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(out).toContain(path.join(bin, 'hestia-dev'));
    expect(existsSync(path.join(bin, 'hestia-dev'))).toBe(false);
    expect(readlinkSync(path.join(bin, 'hestia'))).toBe(other);
    expect(existsSync(state)).toBe(true);
  });
});

// Where the settings go: DIR/.env in the state folder, with api/.env (here
// a stand-in in the temp HOME) a link to it.
function envHelper(envFile: string, call: string): { out: string; err: string } {
  const pick = ['/^die() /p', '/^place_env_file() {/,/^}/p'].join(';');
  const errFile = path.join(home, '.stderr');
  const script = `set -euo pipefail\n${MESSAGES}C_BOLD= C_RED= C_RESET=\neval "$(sed -n '${pick}' "$SCRIPT")"\n{\n${call}\n} 2>"$ERR_FILE"`;
  const out = execFileSync('bash', ['-c', script], {
    env: { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, ERR_FILE: errFile, ENV_FILE: envFile },
    encoding: 'utf8',
  });
  return { out, err: readFileSync(errFile, 'utf8') };
}

describe('install.sh keeps .env in the state folder', () => {
  let app: string;
  let envFile: string;
  let state: string;

  beforeEach(async () => {
    app = path.join(home, 'app');
    envFile = path.join(app, '.env');
    state = path.join(home, '.config', 'madera', 'hestia');
    await mkdir(app, { recursive: true });
    await mkdir(state, { recursive: true });
  });

  async function expectLinked(content: string): Promise<void> {
    expect(lstatSync(envFile).isSymbolicLink()).toBe(true);
    expect(readlinkSync(envFile)).toBe(path.join(state, '.env'));
    expect(readFileSync(path.join(state, '.env'), 'utf8')).toBe(content);
    expect((await stat(path.join(state, '.env'))).mode & 0o777).toBe(0o600);
  }

  it('a fresh install starts an empty .env there and links to it', async () => {
    envHelper(envFile, `place_env_file '${state}'`);
    await expectLinked('');
  });

  it('moves an older install’s api/.env there, settings and all', async () => {
    await writeFile(envFile, 'AUTH_USERNAME=me\n', { mode: 0o644 });
    envHelper(envFile, `place_env_file '${state}'`);
    await expectLinked('AUTH_USERNAME=me\n');
  });

  it('leaves a link that already leads there as it is', async () => {
    await writeFile(path.join(state, '.env'), 'AUTH_USERNAME=me\n', { mode: 0o600 });
    await symlink(path.join(state, '.env'), envFile);
    envHelper(envFile, `place_env_file '${state}'; place_env_file '${state}'`);
    await expectLinked('AUTH_USERNAME=me\n');
  });

  it('takes the settings along to a new state folder, keeping the old copy', async () => {
    const old = path.join(home, 'old-state');
    await mkdir(old, { recursive: true });
    await writeFile(path.join(old, '.env'), 'AUTH_USERNAME=me\n');
    await symlink(path.join(old, '.env'), envFile);
    envHelper(envFile, `place_env_file '${state}'`);
    await expectLinked('AUTH_USERNAME=me\n');
    expect(existsSync(path.join(old, '.env'))).toBe(true);
  });

  it('refuses to choose between an api/.env file and one already in the state folder', async () => {
    await writeFile(envFile, 'AUTH_USERNAME=app\n');
    await writeFile(path.join(state, '.env'), 'AUTH_USERNAME=state\n');
    expect(() => envHelper(envFile, `place_env_file '${state}'`)).toThrow();
    expect(readFileSync(envFile, 'utf8')).toBe('AUTH_USERNAME=app\n');
    expect(readFileSync(path.join(state, '.env'), 'utf8')).toBe('AUTH_USERNAME=state\n');
  });
});

// A release bundle, as the one-line installer unpacks it: install.sh copied
// into a folder that has the marker and a prebuilt dist/, run with
// --deps-only --skip-build so nothing is fetched. It must stop there,
// writing nothing: no .env, no link, no unit.
describe('install.sh in a release bundle', () => {
  it('knows it is one, and --deps-only stops before any setup', async () => {
    const app = path.join(home, 'bundle');
    for (const dir of ['scripts', 'dist/src', 'dist/scripts', 'node_modules/express']) await mkdir(path.join(app, dir), { recursive: true });
    await writeFile(path.join(app, 'scripts', 'install.sh'), readFileSync(SCRIPT));
    // And its per-platform parts, which it sources (scripts/release-public.sh copies both).
    await cp(path.join(API_DIR, 'scripts', 'install'), path.join(app, 'scripts', 'install'), { recursive: true });
    // The bundle carries the script's text beside it (scripts/release-public.sh).
    await cp(I18N_DIR, path.join(app, 'scripts', 'i18n'), { recursive: true });
    await writeFile(path.join(app, 'package.json'), JSON.stringify({ engines: { node: '>=18.0.0' } }));
    await writeFile(path.join(app, '.hestia-release'), 'v1.2.3\n');
    await writeFile(path.join(app, 'dist', 'src', 'main.js'), '');
    await writeFile(path.join(app, 'dist', 'scripts', 'write-env.js'), '');
    const out = execFileSync('bash', [path.join(app, 'scripts', 'install.sh'), '--deps-only', '--skip-build'], {
      env: { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: home },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(out).toContain('版本 v1.2.3');
    expect(out).toContain('--deps-only');
    expect(execFileSync('bash', [path.join(app, 'scripts', 'install.sh'), '--help'], { env: { PATH: process.env.PATH ?? '', HOME: home, LANG: 'en_US.UTF-8' }, encoding: 'utf8' }))
      .toMatch(/^Usage: api\/scripts\/install\.sh \[options\]/);
    expect(existsSync(path.join(app, '.env'))).toBe(false);
    expect(existsSync(path.join(home, '.local', 'bin', 'hestia'))).toBe(false);
    expect(existsSync(path.join(home, '.config', 'systemd'))).toBe(false);
    expect(existsSync(path.join(home, 'Library', 'LaunchAgents'))).toBe(false);
  });
});

// --with-web (docs/plans/local-mode.md stage 2): a source checkout builds
// its web/ too; a bundle has one already; a folder with no web/ beside it
// (the public repo's clone) can't.
describe('install.sh --with-web', () => {
  async function app(release: boolean): Promise<string> {
    const dir = path.join(home, 'checkout', 'api');
    for (const sub of ['scripts', 'dist/src', 'dist/scripts', 'node_modules/express']) await mkdir(path.join(dir, sub), { recursive: true });
    await writeFile(path.join(dir, 'scripts', 'install.sh'), readFileSync(SCRIPT));
    await cp(path.join(API_DIR, 'scripts', 'install'), path.join(dir, 'scripts', 'install'), { recursive: true });
    await cp(I18N_DIR, path.join(dir, 'scripts', 'i18n'), { recursive: true });
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ engines: { node: '>=18.0.0' } }));
    if (release) await writeFile(path.join(dir, '.hestia-release'), 'v1.2.3\n');
    await writeFile(path.join(dir, 'dist', 'src', 'main.js'), '');
    await writeFile(path.join(dir, 'dist', 'scripts', 'write-env.js'), '');
    return dir;
  }
  const install = (dir: string, args: string[]) => {
    try {
      return { status: 0, out: execFileSync('bash', [path.join(dir, 'scripts', 'install.sh'), ...args], { env: { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (error) {
      const failed = error as { status: number; stdout: string; stderr: string };
      return { status: failed.status, out: failed.stdout + failed.stderr };
    }
  };

  it('stops before building anything where there is no web/ beside api/', async () => {
    const dir = await app(false);
    const { status, out } = install(dir, ['--with-web', '--deps-only']);
    expect(status).not.toBe(0);
    expect(out).toContain(`這裡沒有網頁的原始碼（${path.join(home, 'checkout', 'web')}）`);
    expect(out).not.toContain('npm ci');
  });

  it('in a release bundle says the web is already there', async () => {
    const dir = await app(true);
    const { status, out } = install(dir, ['--with-web', '--deps-only', '--skip-build']);
    expect(status).toBe(0);
    expect(out).toContain('版本包已經帶有網頁');
  });
});

// The per-platform modules (scripts/install/platform-*.sh): which one is
// picked, and each one's pieces, sourced on their own with the helpers they
// lean on stubbed. Nothing here talks to the real systemd, launchd or
// Tailscale: the programs they call are stand-ins on PATH.
const PLATFORM_DIR = path.join(API_DIR, 'scripts', 'install');
const STUBS = 'have() { command -v "$1" >/dev/null 2>&1; }\ndie() { printf \'DIE %s\\n\' "$*"; exit 1; }\nwarn() { printf \'WARN %s\\n\' "$*"; }\nnote() { printf \'NOTE %s\\n\' "$*"; }\nok() { printf \'OK %s\\n\' "$*"; }\nsay() { printf \'%s\\n\' "$*"; }\nlink() { printf \'LINK %s\\n\' "$*"; }\nrun_quiet() { shift; "$@"; }\nUNIT_MARKER="# Written by Hestia scripts/install.sh"\n';

/** Puts executable stand-ins (name → script body) in a folder and returns a PATH starting with it. */
async function stubPath(stubs: Record<string, string>): Promise<string> {
  const dir = path.join(home, 'stub-bin');
  await mkdir(dir, { recursive: true });
  for (const [name, body] of Object.entries(stubs)) {
    await writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`);
    await chmod(path.join(dir, name), 0o755);
  }
  return `${dir}:${process.env.PATH ?? ''}`;
}

// What install.sh sets before it sources a platform module.
const HEAP_CEILING_MB = /^SERVICE_HEAP_CEILING_MB=(\d+)$/m.exec(readFileSync(SCRIPT, 'utf8'))?.[1] ?? '';

function platformShell(platform: 'linux' | 'darwin', call: string, env: Record<string, string> = {}): string {
  const script = `set -euo pipefail\n${MESSAGES}${STUBS}LOG_FILE="$HOME/install.log"\n. '${PLATFORM_DIR}/platform-${platform}.sh'\n${call}`;
  return execFileSync('bash', ['-c', script], { env: { PATH: process.env.PATH ?? '', HOME: home, USER: 'me', SERVICE_HEAP_CEILING_MB: HEAP_CEILING_MB, ...env }, encoding: 'utf8' });
}

describe('install.sh picks one platform module', () => {
  const status = (system: string) => {
    try {
      execFileSync('bash', [SCRIPT, '--status'], { env: { PATH: process.env.PATH ?? '', HOME: home, LANG: 'en_US.UTF-8', HESTIA_INSTALL_PLATFORM: system }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return '';
    } catch (error) {
      return String((error as { stderr?: string }).stderr);
    }
  };

  it('sends native Windows to WSL, and names any other system it can’t run on', () => {
    expect(status('MINGW64_NT-10.0-26100')).toContain('Install WSL');
    expect(status('Windows_NT')).toContain('Install WSL');
    expect(status('SunOS')).toMatch(/This system \(.*\) isn't supported/);
  });

  it('has a module for Linux and for macOS defining the functions install.sh lists', () => {
    const lines = readFileSync(SCRIPT, 'utf8').split('\n');
    // The interface, listed once in install.sh's platform section.
    const listed = lines.flatMap((line) => /^#\s+(platform_[a-z0-9_]+)\s/.exec(line)?.[1] ?? []).sort();
    expect(listed.length).toBeGreaterThan(10);
    const defined = (platform: string) => readFileSync(path.join(PLATFORM_DIR, `platform-${platform}.sh`), 'utf8')
      .split('\n').flatMap((line) => /^(platform_[a-z0-9_]+)\(\) \{/.exec(line)?.[1] ?? []).sort();
    expect(defined('linux')).toEqual(listed);
    expect(defined('darwin')).toEqual(listed);
    // install.sh calls nothing outside the list.
    const called = new Set(lines.filter((line) => !/^\s*#/.test(line)).flatMap((line) => line.match(/\bplatform_[a-z0-9_]+/g) ?? []));
    expect(called.size).toBeGreaterThan(10);
    for (const name of called) expect(listed, name).toContain(name);
  });
});

describe('install.sh on Linux (platform-linux.sh)', () => {
  it('names the systemd unit after --service-name, and refuses a name systemd would not take', () => {
    expect(platformShell('linux', 'platform_service_configure hestia-api; printf "%s|%s" "$SERVICE_NAME" "$SERVICE_FILE"'))
      .toBe(`hestia-api.service|${path.join(home, '.config', 'systemd', 'user', 'hestia-api.service')}`);
    expect(platformShell('linux', 'platform_service_configure second.service; printf %s "$SERVICE_NAME"')).toBe('second.service');
    // What .env records (HESTIA_SERVICE_NAME): the name without .service.
    expect(platformShell('linux', 'platform_service_configure hestia-dev-api.service; printf %s "$SERVICE_BASE_NAME"')).toBe('hestia-dev-api');
    expect(platformShell('linux', 'platform_service_configure hestia-dev-api; printf %s "$SERVICE_BASE_NAME"')).toBe('hestia-dev-api');
    expect(() => platformShell('linux', 'platform_service_configure "a b"')).toThrow();
  });

  it("gives the service file install.sh's one heap ceiling, 768 MB", () => {
    expect(readFileSync(SCRIPT, 'utf8')).toMatch(/^SERVICE_HEAP_CEILING_MB=768$/m);
  });

  it('writes the unit as before: our marker, the absolute node, and KillMode=process', () => {
    const unit = platformShell('linux', `platform_service_configure hestia-api; API_DIR=/opt/hestia/api NODE_BIN='/n/node' PATH='/usr/bin:/bin'; write_unit; cat "$SERVICE_FILE"; printf 'WD=%s' "$(platform_service_working_dir)"`);
    expect(unit).toMatch(/^# Written by Hestia scripts\/install\.sh \(\/opt\/hestia\/api\/scripts\/install\.sh\)/);
    expect(unit).toContain('ExecStart="/n/node" --max-old-space-size=768 --env-file=.env dist/src/main.js\n');
    expect(unit).toContain('Environment="PATH=/usr/bin:/bin"\n');
    expect(unit).toContain('KillMode=process\n');
    expect(unit).toContain('WD=/opt/hestia/api');
  });

  it('opens the browser for hestia web on WSL or a graphical session, never over SSH', () => {
    const desktop = (env: Record<string, string>) => platformShell('linux', 'platform_has_desktop && echo yes || echo no', env).trim();
    expect(desktop({ DISPLAY: ':0' })).toBe('yes');
    expect(desktop({ WAYLAND_DISPLAY: 'wayland-0' })).toBe('yes');
    expect(desktop({ WSL_DISTRO_NAME: 'Ubuntu' })).toBe('yes');
    expect(desktop({ DISPLAY: ':0', SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' })).toBe('no');
    // A server with no screen (this test's own kernel isn't WSL's on the hosts that run it).
    if (!/microsoft/i.test(existsSync('/proc/sys/kernel/osrelease') ? readFileSync('/proc/sys/kernel/osrelease', 'utf8') : '')) expect(desktop({})).toBe('no');
  });

  it('reads its log with journalctl and downloads the Linux Node.js', () => {
    expect(platformShell('linux', 'platform_service_configure x; platform_service_follow_command; echo; platform_node_os')).toBe('journalctl --user -u x.service -f\nlinux');
  });
});

// Updating the Tailscale install.sh put in ~/.local/bin (--update-tailscale,
// and every --tailscale re-run): pkgs.tailscale.com stood in for by a fake
// curl serving a tarball made here, systemctl by one that logs and opens
// the socket the restarted tailscaled would.
// Each run starts bash, node, tar and a few stand-ins: more than the default
// 5 s on a host busy with other checks.
describe('install.sh updates its own Tailscale (platform-linux.sh)', { timeout: 20_000 }, () => {
  const ARCH: Record<string, string> = { x64: 'amd64', arm64: 'arm64', arm: 'arm', ia32: '386' };
  const runtimes: string[] = [];
  afterEach(async () => {
    for (const dir of runtimes.splice(0)) await rm(dir, { recursive: true, force: true });
  });
  const tsJson = 'eval "$(sed -n \'/^ts_json() {/,/^}/p\' "$SCRIPT")"';

  async function setUp(installed: string, latest: string): Promise<Record<string, string>> {
    const fixture = path.join(home, 'fixture');
    const folder = `tailscale_${latest}_${ARCH[process.arch]}`;
    await mkdir(path.join(fixture, folder), { recursive: true });
    for (const name of ['tailscale', 'tailscaled']) {
      await writeFile(path.join(fixture, folder, name), `#!/bin/sh\necho ${latest}\n`);
      await chmod(path.join(fixture, folder, name), 0o755);
    }
    execFileSync('tar', ['-czf', path.join(fixture, `${folder}.tgz`), '-C', fixture, folder]);
    await writeFile(path.join(fixture, `${folder}.tgz.sha256`), createHash('sha256').update(readFileSync(path.join(fixture, `${folder}.tgz`))).digest('hex') + '\n');
    const bin = path.join(home, '.local', 'bin');
    await mkdir(bin, { recursive: true });
    for (const name of ['tailscale', 'tailscaled']) {
      await writeFile(path.join(bin, name), `#!/bin/sh\necho ${installed}\n`);
      await chmod(path.join(bin, name), 0o755);
    }
    // Short: a socket's path has a length limit the temp HOME would pass on macOS.
    const runtime = await mkdtemp('/tmp/hts-');
    runtimes.push(runtime);
    await mkdir(path.join(runtime, 'tailscale'), { recursive: true });
    const stubs: Record<string, string> = {
      curl: `url=""; out=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; https://*) url="$1" ;; esac; shift; done
case "$url" in
  *mode=json*) printf '{"Tarballs":{"${ARCH[process.arch]}":"${folder}.tgz"}}' ;;
  *) cp "${fixture}/$(basename "$url")" "$out" ;;
esac`,
      systemctl: `echo "systemctl $*" >>"$HOME/calls"; node -e 'require("net").createServer().listen(process.argv[1], () => process.exit(0))' "${runtime}/tailscale/tailscaled.sock"`,
    };
    // macOS has shasum but no sha256sum: the same check under the name Linux uses.
    if (!existsSync('/usr/bin/sha256sum') && !existsSync('/bin/sha256sum')) stubs.sha256sum = 'exec shasum -a 256 "$@"';
    return { PATH: await stubPath(stubs), XDG_RUNTIME_DIR: runtime, SCRIPT, LANG: 'en_US.UTF-8' };
  }
  const ours = 'mkdir -p "$UNIT_DIR"; printf "%s\\nExecStart=%s --tun=userspace-networking\\n" "$UNIT_MARKER" "$BIN_DIR/tailscaled" >"$TS_UNIT_FILE"; ';
  // pulsar's: set up by hand before install.sh wrote a marker, running the same ~/.local/bin/tailscaled.
  const byHand = 'mkdir -p "$UNIT_DIR"; printf "[Service]\\nExecStart=%s --tun=userspace-networking\\n" "$BIN_DIR/tailscaled" >"$TS_UNIT_FILE"; ';
  const run = (call: string, env: Record<string, string>) => platformShell('linux', `${tsJson}\nBIN_DIR="$HOME/.local/bin"\n${call}`, env);

  it('downloads the newer release, checks it, puts it in place and restarts the service', async () => {
    const env = await setUp('1.102.4', '1.104.4');
    const out = run(`${ours}platform_tailscale_update 1; "$BIN_DIR/tailscaled"`, env);
    expect(out).toContain('NOTE Updating Tailscale from 1.102.4 to 1.104.4');
    expect(out.trim().split('\n').at(-1)).toBe('1.104.4');
    expect(readFileSync(path.join(home, 'calls'), 'utf8')).toBe('systemctl --user restart tailscaled.service\n');
  });

  it('updates one set up by hand the same way, without touching its unit', async () => {
    const env = await setUp('1.102.4', '1.104.4');
    const out = run(`${byHand}platform_tailscale_update 1; "$BIN_DIR/tailscaled"; grep -c . "$TS_UNIT_FILE"`, env);
    expect(out).toContain('NOTE Updating Tailscale from 1.102.4 to 1.104.4');
    expect(out.trim().split('\n').slice(-2)).toEqual(['1.104.4', '2']);
  });

  it('leaves the newest release alone', async () => {
    const env = await setUp('1.104.4', '1.104.4');
    expect(run(`${ours}platform_tailscale_update 1`, env)).toBe('OK Tailscale 1.104.4 is the newest release\n');
    expect(existsSync(path.join(home, 'calls'))).toBe(false);
  });

  it('touches no Tailscale but this user’s own: says how when asked, quietly otherwise', async () => {
    const env = await setUp('1.102.4', '1.104.4');
    expect(run('platform_tailscale_update 1 || echo failed', env)).toMatch(/^WARN This host’s Tailscale isn’t one in ~\/\.local\/bin.*\nfailed\n$/);
    expect(run('platform_tailscale_update && echo fine', env)).toBe('fine\n');
    expect(existsSync(path.join(home, 'calls'))).toBe(false);
  });

  it('refuses a download whose SHA-256 doesn’t match', async () => {
    const env = await setUp('1.102.4', '1.104.4');
    await writeFile(path.join(home, 'fixture', `tailscale_1.104.4_${ARCH[process.arch]}.tgz.sha256`), '0'.repeat(64));
    let said = '';
    try {
      run(`${ours}platform_tailscale_update 1`, env);
    } catch (error) {
      said = String((error as { stdout?: string }).stdout);
    }
    expect(said).toContain("DIE The Tailscale download's SHA-256 doesn't match");
    expect(execFileSync(path.join(home, '.local', 'bin', 'tailscaled'), { encoding: 'utf8' })).toBe('1.102.4\n');
  });
});

describe('install.sh on macOS (platform-darwin.sh)', () => {
  it('opens the browser for hestia web at the Mac itself, not over SSH', () => {
    const desktop = (env: Record<string, string>) => platformShell('darwin', 'platform_has_desktop && echo yes || echo no', env).trim();
    expect(desktop({})).toBe('yes');
    expect(desktop({ SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' })).toBe('no');
    expect(desktop({ SSH_TTY: '/dev/ttys001' })).toBe('no');
  });

  // Full Disk Access for the service's node: only the person at the Mac
  // grants it; asked once per node, the setting's page opened on yes.
  describe('platform_folder_access_offer', () => {
    const offer = async (answer: 'yes' | 'no' | 'not asking') => {
      const stub = await stubPath({ open: 'printf "%s\\n" "$*" >> "$HOME/open.log"', pbcopy: 'cat > "$HOME/clipboard"' });
      await writeFile(path.join(home, 'node'), '');
      const confirm = answer === 'yes' ? 'confirm() { return 0; }' : 'confirm() { return 1; }';
      const out = platformShell('darwin', `step() { printf 'STEP %s\\n' "$*"; }; ${confirm}; COMMAND_NAME=hestia; INTERACTIVE=${answer === 'not asking' ? 0 : 1}; platform_folder_access_offer "$HOME/node" "$HOME/state"; platform_folder_access_offer "$HOME/node" "$HOME/state"`, { PATH: stub, LANG: 'en_US.UTF-8' });
      const opened = await readFile(path.join(home, 'open.log'), 'utf8').catch(() => '');
      return { out, opened };
    };

    it('on yes opens Full Disk Access and Finder with the node picked, and asks once per node', async () => {
      const { out, opened } = await offer('yes');
      expect(out.match(/^STEP /gm)).toHaveLength(1);
      expect(opened.split('\n').filter(Boolean)).toEqual(['x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles', `-R ${path.join(await realpath(home), 'node')}`]);
      expect(out).toContain('LINK ');
      expect(await readFile(path.join(home, 'clipboard'), 'utf8')).toBe(path.join(await realpath(home), 'node'));
      expect(out).toContain('hestia folder-access');
      expect((await readFile(path.join(home, 'state', 'folder-access-asked'), 'utf8')).trim()).toBe(path.join(await realpath(home), 'node'));
    });

    it('still asks on a re-run that keeps its settings (asking nothing else), not under --yes', async () => {
      const stub = await stubPath({ open: 'printf "%s\\n" "$*" >> "$HOME/open.log"', pbcopy: 'cat > "$HOME/clipboard"' });
      await writeFile(path.join(home, 'node'), '');
      const run = (canAsk: number) => platformShell('darwin', `step() { :; }; confirm() { [ "$INTERACTIVE" = 1 ]; }; COMMAND_NAME=hestia; INTERACTIVE=0; CAN_ASK=${canAsk}; platform_folder_access_offer "$HOME/node" "$HOME/state-${canAsk}"`, { PATH: stub, LANG: 'en_US.UTF-8' });
      run(0);
      expect(await readFile(path.join(home, 'open.log'), 'utf8').catch(() => '')).toBe('');
      run(1);
      expect(await readFile(path.join(home, 'open.log'), 'utf8')).toContain('Privacy_AllFiles');
    });

    it('offers the launcher’s app in place of node when the service runs under one, and asks again for another signer', async () => {
      const stub = await stubPath({ open: 'printf "%s\\n" "$*" >> "$HOME/open.log"', pbcopy: 'cat > "$HOME/clipboard"', codesign: 'echo "designated => identifier x and $(cat "$HOME/signer")"' });
      const app = path.join(home, 'Hestia.app');
      const run = () => platformShell('darwin', `step() { printf 'STEP %s\\n' "$*"; }; confirm() { return 0; }; COMMAND_NAME=hestia; INTERACTIVE=1; SERVICE_LAUNCHER_APP='${app}'; platform_folder_access_offer "$HOME/node" "$HOME/state"`, { PATH: stub, LANG: 'en_US.UTF-8' });
      await writeFile(path.join(home, 'signer'), 'team A');
      expect(run()).toContain(`LINK ${app}`);
      expect(await readFile(path.join(home, 'clipboard'), 'utf8')).toBe(app);
      expect(await readFile(path.join(home, 'open.log'), 'utf8')).toContain(`-R ${app}`);
      expect(run()).not.toContain('STEP ');
      await writeFile(path.join(home, 'signer'), 'team B');
      expect(run()).toContain('STEP ');
    });

    it('on no, or not asking, opens nothing and says where to allow it later', async () => {
      for (const answer of ['no', 'not asking'] as const) {
        await rm(path.join(home, 'state'), { recursive: true, force: true });
        const { out, opened } = await offer(answer);
        expect(opened).toBe('');
        expect(out).toContain('Settings › Folder access');
      }
    });
  });

  it('names the LaunchAgent me.maderaojen.<name>, with its log under ~/Library/Logs', () => {
    expect(platformShell('darwin', 'platform_service_configure hestia-api; printf "%s|%s|%s" "$SERVICE_NAME" "$SERVICE_FILE" "$SERVICE_LOG"'))
      .toBe(`me.maderaojen.hestia-api|${path.join(home, 'Library', 'LaunchAgents', 'me.maderaojen.hestia-api.plist')}|${path.join(home, 'Library', 'Logs', 'Hestia', 'hestia-api.log')}`);
    expect(platformShell('darwin', 'platform_service_configure me.maderaojen.second.service; printf %s "$SERVICE_NAME"')).toBe('me.maderaojen.second');
    expect(platformShell('darwin', 'platform_service_configure me.maderaojen.hestia-dev-api; printf %s "$SERVICE_BASE_NAME"')).toBe('hestia-dev-api');
    expect(() => platformShell('darwin', 'platform_service_configure "a b"')).toThrow();
  });

  it('writes a LaunchAgent that keeps the tmux server when it stops, escaped for XML', async () => {
    // plutil is macOS's; elsewhere a stand-in that accepts anything. A
    // function, not a stub on PATH: the call below sets PATH itself.
    const plutilStandIn = process.platform === 'darwin' ? '' : 'plutil() { return 0; }; ';
    const plist = platformShell('darwin', `${plutilStandIn}platform_service_configure hestia-api; API_DIR='/opt/a&b--c' NODE_BIN='/n/node' PATH='/usr/bin:/bin'; write_plist; cat "$SERVICE_FILE"`);
    expect(plist).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<!-- # Written by Hestia scripts\/install\.sh \(\/opt\/a&amp;b- -c\/scripts\/install\.sh\)/);
    expect(plist).toContain('<key>AbandonProcessGroup</key>\n  <true/>');
    expect(plist).toContain('<key>ProcessType</key>\n  <string>Interactive</string>');
    expect(plist).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plist).toContain('<key>SuccessfulExit</key>\n    <false/>');
    expect(plist).toContain('<string>/opt/a&amp;b--c</string>');
    expect(plist).toContain('<string>/n/node</string>\n    <string>--max-old-space-size=768</string>\n    <string>--env-file=.env</string>\n    <string>dist/src/main.js</string>');
    expect(plist).toContain('<key>PATH</key>\n    <string>/usr/bin:/bin</string>');
    // launchd gives an agent no locale (tmux would print a tab as "_"): the installer's UTF-8 one, else en_US.UTF-8.
    expect(plist).toMatch(/<key>LANG<\/key>\n {4}<string>[^<]*\.UTF-8<\/string>/i);
    expect(platformShell('darwin', 'LC_ALL=; LANG=zh_TW.UTF-8; service_lang')).toBe('zh_TW.UTF-8');
    expect(platformShell('darwin', 'LC_ALL=; LANG=C; service_lang')).toBe('en_US.UTF-8');
    if (process.platform === 'darwin') {
      // Valid (write_plist lints it), and read back unescaped.
      expect(platformShell('darwin', 'platform_service_configure hestia-api; printf %s "$(platform_service_working_dir)"')).toBe('/opt/a&b--c');
    }
  });

  // `launchctl print gui/<uid>/<label>` as macOS 26.7 prints it (trimmed).
  // macos.tcc.new-node-asks-again: node runs under a signed launcher app,
  // the program macOS keeps the folder permissions against.
  describe('the launcher the service runs node under', () => {
    const plutilStandIn = process.platform === 'darwin' ? '' : 'plutil() { return 0; }; ';

    it('puts the launcher before node and names its app as the job’s, when there is one', () => {
      const plist = platformShell('darwin', `${plutilStandIn}platform_service_configure hestia-dev-api; API_DIR=/opt/api NODE_BIN=/n/node; SERVICE_LAUNCHER_EXE="$LAUNCHER_EXE" SERVICE_LAUNCHER_APP="$LAUNCHER_APP"; write_plist; cat "$SERVICE_FILE"`);
      const exe = path.join(home, 'Library', 'Application Support', 'Hestia', 'hestia-dev-api', 'Hestia.app', 'Contents', 'MacOS', 'hestia-host');
      expect(plist).toMatch(new RegExp(`<key>ProgramArguments</key>\\n  <array>\\n(?: +<!--[^]*?-->\\n)? +<string>${exe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</string>\\n +<string>/n/node</string>\\n +<string>--max-old-space-size=`));
      expect(plist).toContain('<key>AssociatedBundleIdentifiers</key>\n  <array>\n    <string>me.maderaojen.hestia-dev-api</string>\n  </array>');
      if (process.platform === 'darwin') {
        expect(platformShell('darwin', 'platform_service_configure hestia-dev-api; plutil -extract ProgramArguments.1 raw -o - "$SERVICE_FILE"').trim()).toBe('/n/node');
      }
    });

    it('runs node itself, as before, when there is none', () => {
      const plist = platformShell('darwin', `${plutilStandIn}platform_service_configure hestia-api; API_DIR=/opt/api NODE_BIN=/n/node; write_plist; cat "$SERVICE_FILE"`);
      expect(plist).toMatch(/<key>ProgramArguments<\/key>\n {2}<array>\n {4}<string>\/n\/node<\/string>/);
      expect(plist).not.toContain('AssociatedBundleIdentifiers');
    });

    it('an app per service, named for its command, its bundle id the job’s label', () => {
      const info = platformShell('darwin', 'platform_service_configure hestia-dev-api; COMMAND_NAME=hestia-dev; launcher_info_plist');
      expect(info).toContain('<key>CFBundleIdentifier</key>\n  <string>me.maderaojen.hestia-dev-api</string>');
      expect(info).toContain('<key>CFBundleName</key>\n  <string>Hestia (hestia-dev)</string>');
      expect(info).toContain('<key>CFBundleExecutable</key>\n  <string>hestia-host</string>');
      expect(platformShell('darwin', 'platform_service_configure hestia-api; COMMAND_NAME=hestia; launcher_display_name')).toBe('Hestia');
    });

    it('without a compiler, says what that costs and leaves node to run itself', async () => {
      const stub = await stubPath({ 'xcode-select': 'exit 2' });
      const out = platformShell('darwin', 'platform_service_configure hestia-api; platform_service_launcher; printf "EXE=[%s]\\n" "$SERVICE_LAUNCHER_EXE"', { PATH: stub, LANG: 'en_US.UTF-8' });
      expect(out).toContain('NOTE ');
      expect(out).toContain('xcode-select --install');
      expect(out).toContain('EXE=[]');
    });

    it.runIf(process.platform === 'darwin')('builds and signs it once, keeps it through a new node, rebuilds only when it changes', async () => {
      const env = { HESTIA_LAUNCHER_IDENTITY: '-', LANG: 'en_US.UTF-8' };
      const run = 'platform_service_configure hestia-api; COMMAND_NAME=hestia; platform_service_launcher; printf "EXE=%s\\n" "$SERVICE_LAUNCHER_EXE"';
      const first = platformShell('darwin', run, env);
      expect(first).toContain('OK Built ');
      const exe = /^EXE=(.+)$/m.exec(first)?.[1] ?? '';
      expect(exe).toBe(path.join(home, 'Library', 'Application Support', 'Hestia', 'hestia-api', 'Hestia.app', 'Contents', 'MacOS', 'hestia-host'));
      const signed = execFileSync('codesign', ['-d', '-r-', path.dirname(path.dirname(path.dirname(exe)))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      expect(signed).toMatch(/designated => /);
      // Runs what it is given as its child, in its app's name, and ends as the child did.
      const child = spawnSync(exe, ['/bin/sh', '-c', 'printf %s "$HESTIA_HOST_APP"; exit 7'], { encoding: 'utf8' });
      expect(child.stdout).toBe(path.join(await realpath(home), 'Library', 'Application Support', 'Hestia', 'hestia-api', 'Hestia.app'));
      expect(child.status).toBe(7);
      expect(spawnSync(exe, ['/bin/sh', '-c', 'kill -TERM $$']).signal).toBe('SIGTERM');
      // Another run (a new node, a new Hestia): the same launcher, untouched.
      const again = platformShell('darwin', run, env);
      expect(again).toContain('OK Hestia runs under ');
      // Another command name changes its Info.plist: built again.
      expect(platformShell('darwin', run.replace('COMMAND_NAME=hestia', 'COMMAND_NAME=other'), env)).toContain('OK Built ');
    });
  });

  const printed = (state: string, last: string) => `gui/501/me.maderaojen.hestia-api = {\n\tactive count = 1\n\tpath = /Users/me/Library/LaunchAgents/me.maderaojen.hestia-api.plist\n\ttype = LaunchAgent\n\tstate = ${state}\n\n\tprogram = /n/node\n\tlast exit code = ${last}\n\n\tspawn type = daemon (3)\n\tjobs = {\n\t\tstate = active\n\t}\n}`;

  it('reads the agent’s state from launchctl: missing, unloaded, running, stopped or failed', async () => {
    const state = async (launchctl: string, plist = true) => {
      const PATH = await stubPath({ launchctl });
      return platformShell('darwin', `platform_service_configure hestia-api; ${plist ? 'mkdir -p "${SERVICE_FILE%/*}"; : >"$SERVICE_FILE"; ' : ''}launchd_job_state`, { PATH });
    };
    expect(await state('exit 0', false)).toBe('missing');
    expect(await state('echo "Could not find service" >&2; exit 113')).toBe('unloaded');
    expect(await state(`cat <<'EOF'\n${printed('running', '(never exited)')}\nEOF`)).toBe('running');
    expect(await state(`cat <<'EOF'\n${printed('not running', '0')}\nEOF`)).toBe('stopped');
    expect(await state(`cat <<'EOF'\n${printed('not running', '78: EX_CONFIG')}\nEOF`)).toBe('failed');
  });

  it('installs by booting a loaded agent out and bootstrapping it again, never touching tmux', async () => {
    const log = path.join(home, 'launchctl.calls');
    // Loaded until booted out.
    const PATH = await stubPath({
      launchctl: `echo "$*" >>'${log}'\ncase "$1" in\n  print) [ -e '${log}.out' ] && exit 113; [ "$2" = gui/$(id -u) ] && exit 0; printf '\\tstate = running\\n' ;;\n  bootout) : >'${log}.out' ;;\nesac\nexit 0`,
      plutil: 'exit 0',
    });
    platformShell('darwin', 'platform_service_configure hestia-api; API_DIR=/opt/h NODE_BIN=/n/node; platform_service_install', { PATH });
    const uid = execFileSync('id', ['-u'], { encoding: 'utf8' }).trim();
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter((call) => !call.startsWith('print'));
    expect(calls).toEqual([
      `enable gui/${uid}/me.maderaojen.hestia-api`,
      `bootout gui/${uid}/me.maderaojen.hestia-api`,
      `bootstrap gui/${uid} ${path.join(home, 'Library', 'LaunchAgents', 'me.maderaojen.hestia-api.plist')}`,
    ]);
  });

  it('has no linger to turn on, and says nothing here: what keeps other devices away is said with 遠端控制 (remote-away.test.ts)', async () => {
    const PATH = await stubPath({ defaults: 'exit 1', fdesetup: 'echo true', pmset: "printf ' sleep                10\\n'" });
    expect(platformShell('darwin', 'LINGER=0 platform_keep_running', { PATH, LANG: 'en_US.UTF-8' })).toBe('');
    expect(platformShell('darwin', 'LINGER=1 platform_keep_running', { PATH, LANG: 'en_US.UTF-8' })).toBe('');
  });

  it('uses only the Tailscale app, and stops with what to install when there is none', async () => {
    const PATH = await stubPath({ tailscale: 'exit 0' });
    expect(platformShell('darwin', 'platform_tailscale_pick; printf %s "${TS_CMD[0]}"', { PATH })).toBe(path.join(home, 'stub-bin', 'tailscale'));
    // die (a stand-in here) exits the subshell: what it said is the output.
    // A PATH with only awk (msg reads the locale files with it), not /usr/bin:
    // a host with Tailscale there (a Linux runner) would have it picked.
    const bare = path.join(home, 'bare-bin');
    await mkdir(bare);
    await symlink(execFileSync('sh', ['-c', 'command -v awk'], { encoding: 'utf8' }).trim(), path.join(bare, 'awk'));
    expect(platformShell('darwin', `TS_MAC_APP_CLI=/nonexistent; PATH=${bare}; platform_tailscale_pick || (platform_tailscale_provide) || true`, { LANG: 'en_US.UTF-8' }))
      .toMatch(/^DIE Tailscale isn't installed\. On macOS, install the Tailscale app/);
  });

  it.skipIf(!existsSync('/usr/bin/shasum'))('checks downloads with shasum', async () => {
    await writeFile(path.join(home, 'f'), 'hi\n');
    const sum = execFileSync('shasum', ['-a', '256', path.join(home, 'f')], { encoding: 'utf8' }).split(' ')[0];
    expect(platformShell('darwin', `cd "$HOME"; printf '%s  f\\n' '${sum}' | platform_sha256_check && echo good`)).toBe('good\n');
    expect(() => platformShell('darwin', `cd "$HOME"; printf '%s  f\\n' '${'0'.repeat(64)}' | platform_sha256_check 2>/dev/null`)).toThrow();
  });
});

// The bundled node is only updated when asked (--update-node); which release
// that is, and its SHA-256s, are pinned in install/node.pin, never read
// from nodejs.org at install time.
describe('install.sh pinned_node_version', () => {
  function pinned(env: Record<string, string>): { status: number; out: string } {
    const functions = 'eval "$(sed -n \'/^have() {/p;/^die() {/p;/^pinned_node_version() {/,/^}/p\' "$SCRIPT")"';
    const script = `set -euo pipefail\n${MESSAGES}${functions}\npinned_node_version`;
    try {
      const out = execFileSync('bash', ['-c', script], { env: { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, API_DIR, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return { status: 0, out };
    } catch (e) {
      return { status: (e as { status: number }).status, out: '' };
    }
  }
  const major = () => JSON.parse(readFileSync(path.join(API_DIR, 'package.json'), 'utf8')).engines.node.replace(/[^0-9.]/g, '').split('.')[0];

  it('is the pin, which must be of the major version engines.node asks for', () => {
    expect(pinned({ NODE_PIN_VERSION: `v${major()}.40.2` })).toEqual({ status: 0, out: `v${major()}.40.2\n` });
    expect(pinned({ NODE_PIN_VERSION: 'v99.1.0' }).status).not.toBe(0);
    expect(pinned({}).status).not.toBe(0);
  });

  it('the shipped node.pin: engines.node\'s major, a SHA-256 for every platform the installer downloads for', () => {
    const pin = readFileSync(path.join(API_DIR, 'scripts', 'install', 'node.pin'), 'utf8');
    expect(pin).toMatch(new RegExp(`^NODE_PIN_VERSION=v${major()}\\.\\d+\\.\\d+$`, 'm'));
    for (const platform of ['darwin_arm64', 'darwin_x64', 'linux_arm64', 'linux_x64']) expect(pin).toMatch(new RegExp(`^NODE_PIN_SHA256_${platform}=[0-9a-f]{64}$`, 'm'));
    // Nothing of the node it downloads comes from nodejs.org's index or SHASUMS any more.
    const source = readFileSync(SCRIPT, 'utf8');
    expect(source).not.toMatch(/index\.json|SHASUMS256/);
  });
});

describe('install.sh check_existing_unit', () => {
  const check = (content: string, apiDir: string, platform: 'linux' | 'darwin' = 'darwin') => {
    const unit = path.join(home, platform === 'darwin' ? 'agent.plist' : 'hestia-api.service');
    const functions = 'eval "$(sed -n \'/^check_existing_unit() {/,/^}/p\' "$SCRIPT")"';
    return writeFile(unit, content).then(() => {
      try {
        return platformShell(platform, `SCRIPT='${SCRIPT}'\nSERVICE_FILE='${unit}'\nAPI_DIR='${apiDir}'\nconfirm() { return 0; }\n${functions}\ncheck_existing_unit && echo PASSED`);
      } catch (error) {
        return String((error as { stdout?: string }).stdout);
      }
    });
  };
  const plist = (dir: string, marker: boolean) => `<?xml version="1.0" encoding="UTF-8"?>\n${marker ? '<!-- # Written by Hestia scripts/install.sh (x) — re-run it to change this file. -->\n' : ''}<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>me.maderaojen.hestia-api</string><key>WorkingDirectory</key><string>${dir}</string></dict></plist>\n`;

  it.runIf(process.platform === 'darwin')('takes its own plist, marker or not when it runs this installation, and refuses anyone else’s', async () => {
    const app = path.join(home, 'app');
    expect(await check(plist(app, true), app)).toContain('PASSED');
    const rewritten = await check(plist(app, false), app);
    expect(rewritten).toContain('NOTE');
    expect(rewritten).toContain('PASSED');
    const other = await check(plist(path.join(home, 'elsewhere'), false), app);
    expect(other).toContain('DIE');
    expect(other).not.toContain('PASSED');
  });

  // The same on Linux, where the unit is read with sed: runs anywhere.
  const unit = (dir: string, marker: boolean) => `${marker ? '# Written by Hestia scripts/install.sh (x) — re-run it to change this file.\n' : ''}[Unit]\nDescription=Hestia API\n\n[Service]\nWorkingDirectory=${dir}\nExecStart="/n/node" --env-file=.env dist/src/main.js\n`;

  it('on Linux too: its own unit, marker or not when it runs this installation; anyone else’s refused', async () => {
    const app = path.join(home, 'app');
    const own = await check(unit(app, true), app, 'linux');
    expect(own).toContain('PASSED');
    expect(own).not.toContain('NOTE');
    const rewritten = await check(unit(app, false), app, 'linux');
    expect(rewritten).toContain('NOTE');
    expect(rewritten).toContain('PASSED');
    const other = await check(unit(path.join(home, 'elsewhere'), false), app, 'linux');
    expect(other).toContain('DIE');
    expect(other).not.toContain('PASSED');
    // No WorkingDirectory at all (hand-written): not ours.
    const bare = await check('[Service]\nExecStart=/usr/bin/true\n', app, 'linux');
    expect(bare).toContain('DIE');
  });

  it('on Linux, its own unit for another folder asks before switching (and goes on when told yes)', async () => {
    const out = await check(unit(path.join(home, 'old'), true), path.join(home, 'app'), 'linux');
    expect(out).toContain('WARN');
    expect(out).toContain('PASSED');
  });
});

describe('install.sh kept_node', () => {
  // A node of the machine's (or a version manager's) named in .env: kept on
  // an upgrade while it's still good; anything else gives way to the usual
  // choice (the PATH's node, or the downloaded one).
  async function fakeNode(dir: string, { ok = true, npm = true } = {}): Promise<string> {
    await mkdir(dir, { recursive: true });
    const node = path.join(dir, 'node');
    // node_ok runs it with -e and package.json: exit 0 is recent enough.
    await writeFile(node, `#!/bin/sh\nexit ${ok ? 0 : 1}\n`, { mode: 0o755 });
    if (npm) await writeFile(path.join(dir, 'npm'), '#!/bin/sh\n', { mode: 0o755 });
    return node;
  }
  function kept(envLines: string | null): string {
    const envFile = path.join(home, 'kept.env');
    const functions = 'eval "$(sed -n \'/^env_get() {/,/^}/p;/^node_ok() {/,/^}/p;/^kept_node() {/,/^}/p\' "$SCRIPT")"';
    const write = envLines === null ? '' : `cat > '${envFile}' <<'ENV'\n${envLines}\nENV\n`;
    return execFileSync('bash', ['-c', `set -euo pipefail\n${write}${functions}\nprintf '[%s]' "$(kept_node)"`], {
      env: { PATH: process.env.PATH ?? '', HOME: home, SCRIPT, API_DIR, ENV_FILE: envFile, NODE_HOME: path.join(home, 'share', 'hestia', 'node') },
      encoding: 'utf8',
    });
  }

  it('keeps the node .env names when it runs, is recent enough and has npm beside it', async () => {
    const node = await fakeNode(path.join(home, 'nvm', 'v24', 'bin'));
    expect(kept(`HESTIA_NODE_BIN=${node}`)).toBe(`[${node}]`);
  });

  it('gives way when there is none, it is gone, too old, without npm, or the downloaded one', async () => {
    expect(kept(null)).toBe('[]');
    expect(kept('PORT=4792')).toBe('[]');
    expect(kept(`HESTIA_NODE_BIN=${path.join(home, 'gone', 'node')}`)).toBe('[]');
    expect(kept(`HESTIA_NODE_BIN=${await fakeNode(path.join(home, 'old', 'bin'), { ok: false })}`)).toBe('[]');
    expect(kept(`HESTIA_NODE_BIN=${await fakeNode(path.join(home, 'bare', 'bin'), { npm: false })}`)).toBe('[]');
    const downloaded = await fakeNode(path.join(home, 'share', 'hestia', 'node', 'current', 'bin'));
    expect(kept(`HESTIA_NODE_BIN=${downloaded}`)).toBe('[]');
  });
});

// The node choice as an upgrade runs it (the block after kept_node), against
// stand-in nodes that say which version they are and a fake nodejs.org: an
// installation on an older major than engines asks for (Node 22 before the
// move to 24) is moved to the newest release of the new major — the
// downloaded one without --update-node, since it's no longer recent enough —
// and the version it replaces stays beside it (download_node's policy:
// point current back at it to go back).
describe('install.sh node choice on an upgrade to a new engines major', () => {
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const major = JSON.parse(readFileSync(path.join(API_DIR, 'package.json'), 'utf8')).engines.node.replace(/[^0-9.]/g, '').split('.')[0];
  const newest = `v${major}.40.0`;

  // A node that is `version`: --version says so, node_ok's check sees it.
  async function standIn(dir: string, version: string): Promise<string> {
    await mkdir(dir, { recursive: true });
    const node = path.join(dir, 'node');
    await writeFile(node, `#!/bin/sh\ncase "$1" in\n  --version) echo '${version}' ;;\n  -e) code="$(printf '%s' "$2" | sed "s/process\\.versions\\.node/'${version.slice(1)}'/g")"; shift 2; exec '${process.execPath}' -e "$code" "$@" ;;\n  *) exec '${process.execPath}' "$@" ;;\nesac\n`, { mode: 0o755 });
    await writeFile(path.join(dir, 'npm'), '#!/bin/sh\necho 11.0.0\n', { mode: 0o755 });
    return node;
  }

  // nodejs.org: the pinned release's tarball; its SHA-256 is the pin's.
  let pinnedSum = '';
  async function dist(): Promise<string> {
    const dir = path.join(home, 'dist');
    const name = `node-${newest}-${platform}-${arch}`;
    await standIn(path.join(home, 'pkg', name, 'bin'), newest);
    await mkdir(dir, { recursive: true });
    execFileSync('tar', ['-czf', path.join(dir, `${name}.tar.gz`), '-C', path.join(home, 'pkg'), name]);
    pinnedSum = createHash('sha256').update(readFileSync(path.join(dir, `${name}.tar.gz`))).digest('hex');
    return dir;
  }

  async function upgrade(envLines: string, tampered = false): Promise<{ out: string; nodeBin: string; current: string }> {
    const bin = path.join(home, 'stub-bin');
    // The PATH's node is a too-old 22, so the machine's own isn't picked.
    await standIn(bin, 'v22.23.4');
    await writeFile(path.join(bin, 'curl'), '#!/bin/sh\nout=""; url=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; https://*) url="$1" ;; esac; shift; done\ncase "$url" in\n  */index.json) cat "$DIST/index.json" ;;\n  *) [ -f "$DIST/${url##*/}" ] || exit 22; cp "$DIST/${url##*/}" "$out" ;;\nesac\n', { mode: 0o755 });
    const envFile = path.join(home, 'upgrade.env');
    await writeFile(envFile, `${envLines}\n`);
    const functions = 'eval "$(sed -n \'/^env_get() {/,/^}/p;/^node_ok() {/,/^}/p;/^pinned_node_version() {/,/^}/p;/^node_newer() {/,/^}/p;/^download_node() {/,/^}/p;/^kept_node() {/,/^}/p\' "$SCRIPT")"';
    const choice = 'eval "$(sed -n \'/^KEPT_NODE="$(kept_node)"$/,/^have npm ||/p\' "$SCRIPT")"';
    const out = platformShell(platform, `${functions}\nBUNDLED_NODE=0 UPDATE_NODE=0\n${choice}\nprintf 'NODE_BIN=%s\\n' "$NODE_BIN"`, {
      PATH: `${bin}:/usr/bin:/bin`, SCRIPT, API_DIR, ENV_FILE: envFile, NODE_HOME: nodeHome(), DIST: await dist(),
      NODE_PIN_VERSION: newest, [`NODE_PIN_SHA256_${platform}_${arch}`]: (tampered ? '0'.repeat(64) : pinnedSum),
    });
    return { out, nodeBin: /NODE_BIN=(.*)/.exec(out)?.[1] ?? '', current: readlinkSync(path.join(nodeHome(), 'current')) };
  }
  const nodeHome = () => path.join(home, 'share', 'hestia', 'node');

  it(`moves the downloaded node 22 to the newest ${major}.x, and leaves 22 beside it`, async () => {
    await standIn(path.join(nodeHome(), 'v22.23.4', 'bin'), 'v22.23.4');
    await symlink('v22.23.4', path.join(nodeHome(), 'current'));
    const { out, nodeBin, current } = await upgrade(`HESTIA_NODE_BIN=${path.join(nodeHome(), 'current', 'bin', 'node')}`);
    expect(current).toBe(newest);
    expect(nodeBin).toBe(path.join(nodeHome(), 'current', 'bin', 'node'));
    expect(execFileSync(nodeBin, ['--version'], { encoding: 'utf8' }).trim()).toBe(newest);
    expect(out).toContain(newest);
    expect(existsSync(path.join(nodeHome(), 'v22.23.4', 'bin', 'node'))).toBe(true);
  });

  it(`does not keep a machine node 22 named in .env: downloads the newest ${major}.x`, async () => {
    const brew = await standIn(path.join(home, 'brew', 'bin'), 'v22.23.4');
    const { nodeBin, current } = await upgrade(`HESTIA_NODE_BIN=${brew}`);
    expect(current).toBe(newest);
    expect(nodeBin).toBe(path.join(nodeHome(), 'current', 'bin', 'node'));
  });

  it('installs nothing whose SHA-256 is not the pinned one', async () => {
    await standIn(path.join(nodeHome(), 'v22.23.4', 'bin'), 'v22.23.4');
    await symlink('v22.23.4', path.join(nodeHome(), 'current'));
    await expect(upgrade(`HESTIA_NODE_BIN=${path.join(nodeHome(), 'current', 'bin', 'node')}`, true)).rejects.toThrow();
    expect(readlinkSync(path.join(nodeHome(), 'current'))).toBe('v22.23.4');
    expect(existsSync(path.join(nodeHome(), newest))).toBe(false);
  });

  it(`keeps an older ${major}.x that is still recent enough: a newer one is only mentioned`, async () => {
    await standIn(path.join(nodeHome(), `v${major}.30.0`, 'bin'), `v${major}.30.0`);
    await symlink(`v${major}.30.0`, path.join(nodeHome(), 'current'));
    const { out, current } = await upgrade(`HESTIA_NODE_BIN=${path.join(nodeHome(), 'current', 'bin', 'node')}`);
    expect(current).toBe(`v${major}.30.0`);
    expect(out).toContain(newest);
  });
});
