import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/install/user-tools.sh: tmux in this user's own folder when the
// machine's is missing or too old, never root.
// Run for real in bash against a temp HOME, with a PATH holding only the
// basic tools and stand-ins: curl serves a fake micromamba made here, which
// "installs" a tmux script that reports the version it was asked for.
const API_DIR = path.resolve(import.meta.dirname, '..');
const INSTALL_DIR = path.join(API_DIR, 'scripts', 'install');
const I18N_DIR = path.join(API_DIR, 'scripts', 'i18n');
const PIN = readFileSync(path.join(INSTALL_DIR, 'tmux.pin'), 'utf8');
const pinned = (name: string) => new RegExp(`^${name}='?([^'\\n]*)'?$`, 'm').exec(PIN)?.[1] ?? '';
const TMUX_VERSION = pinned('TMUX_PIN_VERSION');
const CONDA_SPEC = pinned('TMUX_PIN_CONDA_SPEC');

// What user-tools.sh and the platform module call, and nothing else: no
// machine tmux unless a test puts one in.
const TOOLS = ['sh', 'bash', 'sed', 'head', 'tail', 'readlink', 'mktemp', 'tr', 'chmod', 'ln', 'mkdir', 'rm', 'cat', 'dirname', 'uname', 'cp', 'grep', 'env', 'id', 'awk', 'sha256sum', 'shasum', 'perl'];
const STUBS = 'have() { command -v "$1" >/dev/null 2>&1; }\ndie() { printf \'DIE %s\\n\' "$*"; exit 1; }\nwarn() { printf \'WARN %s\\n\' "$*"; }\nnote() { printf \'NOTE %s\\n\' "$*"; }\nok() { printf \'OK %s\\n\' "$*"; }\nsay() { printf \'%s\\n\' "$*"; }\n';

let home: string;
let bin: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'hestia-user-tools-'));
  bin = path.join(home, 'path-bin');
  await mkdir(bin, { recursive: true });
  for (const tool of TOOLS) {
    let found = '';
    try {
      found = execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
    } catch {
      continue;
    }
    if (found.startsWith('/')) await symlink(found, path.join(bin, tool));
  }
  // macOS has shasum but no sha256sum: the Linux module's check under its name.
  if (!existsSync(path.join(bin, 'sha256sum'))) await stub('sha256sum', 'exec shasum -a 256 "$@"');
  await stub('curl', `url=""; out=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; https://*) url="$1" ;; esac; shift; done
echo "curl $url" >>"$HOME/calls"; cp "$HOME/fixture/micromamba" "$out"`);
  await mkdir(path.join(home, 'fixture'), { recursive: true });
  await micromamba(TMUX_VERSION);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function stub(name: string, body: string): Promise<void> {
  const file = path.join(bin, name);
  await rm(file, { force: true });
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
}

/** The fake micromamba: logs its arguments and puts a tmux reporting VERSION in --prefix. */
async function micromamba(version: string): Promise<string> {
  const file = path.join(home, 'fixture', 'micromamba');
  await writeFile(file, `#!/bin/sh
echo "micromamba $*" >>"$HOME/calls"
prefix=""; while [ $# -gt 0 ]; do case "$1" in --prefix) prefix="$2"; shift ;; esac; shift; done
mkdir -p "$prefix/bin"; printf '#!/bin/sh\\necho "tmux ${version}"\\n' >"$prefix/bin/tmux"; chmod 755 "$prefix/bin/tmux"
`);
  await chmod(file, 0o755);
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** A tmux on PATH, as the machine's, reporting VERSION. */
async function machineTmux(version: string): Promise<string> {
  await stub('tmux', `echo "tmux ${version}"`);
  return path.join(bin, 'tmux');
}

function run(call: string, { sha, arch }: { sha?: string; arch?: string } = {}): string {
  const subdir = process.arch === 'arm64' ? 'linux_aarch64' : 'linux_64';
  const lines = [
    'set -euo pipefail',
    `HESTIA_I18N_DIR='${I18N_DIR}'`, '. "$HESTIA_I18N_DIR/msg.sh"', STUBS,
    `. '${INSTALL_DIR}/platform-linux.sh'`, `. '${INSTALL_DIR}/user-tools.sh'`,
    sha ? `MICROMAMBA_PIN_SHA256_${subdir}=${sha}` : '',
    arch ? `uname() { [ "$1" = -m ] && echo ${arch} || command uname "$@"; }` : '',
    call,
  ];
  try {
    return execFileSync(path.join(bin, 'bash'), ['-c', lines.join('\n')], {
      env: { PATH: bin, HOME: home, LANG: 'en_US.UTF-8', TMPDIR: home, LOG_FILE: path.join(home, 'install.log') },
      encoding: 'utf8',
    });
  } catch (error) {
    return String((error as { stdout?: string }).stdout) + String((error as { stderr?: string }).stderr);
  }
}

const calls = () => (existsSync(path.join(home, 'calls')) ? readFileSync(path.join(home, 'calls'), 'utf8') : '');
const tmuxHome = () => path.join(home, '.local', 'share', 'hestia', 'tmux');
const chosen = 'printf "BIN=%s DIR=%s\\n" "$TMUX_BIN" "$TMUX_DIR"; "$TMUX_BIN" -V; printf "PATH=%s\\n" "$PATH"';

describe('tmux_version_ok', () => {
  it('takes 3.0 and newer, a git build as new, and nothing it cannot read', () => {
    const ok = (version: string) => run(`tmux_version_ok '${version}' && echo yes || echo no`).trim();
    for (const version of ['3.0', '3.0a', '3.3a', '3.8', '4.0', 'next-3.9', 'master', 'openbsd-7.6']) expect(ok(version), version).toBe('yes');
    for (const version of ['2.9', '2.9a', '1.8', '']) expect(ok(version), version).toBe('no');
  });
});

// Each run starts bash and a dozen small tools: more than the default 5 s
// on a host busy with other checks.
describe('platform_conda_subdir', () => {
  it('names conda’s platform for each OS and CPU there is a tmux for, and fails on any other', () => {
    const subdir = (platform: string, arch: string) => execFileSync('bash', ['-c', `uname() { echo ${arch}; }\nhave() { :; }\n. '${INSTALL_DIR}/platform-${platform}.sh'\nplatform_conda_subdir || echo none`], { encoding: 'utf8' });
    expect(subdir('linux', 'x86_64')).toBe('linux-64');
    expect(subdir('linux', 'aarch64')).toBe('linux-aarch64');
    expect(subdir('linux', 'riscv64')).toBe('none\n');
    expect(subdir('darwin', 'arm64')).toBe('osx-arm64');
    expect(subdir('darwin', 'x86_64')).toBe('osx-64');
  });
});

describe('ensure_user_tmux', { timeout: 20_000 }, () => {
  it('uses the machine’s tmux when it is recent enough, downloading nothing', async () => {
    const tmux = await machineTmux('3.3a');
    const out = run(`ensure_user_tmux ""; ${chosen}`);
    expect(out).toContain(`BIN=${tmux} DIR=\n`);
    expect(calls()).toBe('');
  });

  it('with no tmux at all: installs the pinned one from conda-forge in its own folder, and links it', async () => {
    const sha = await micromamba(TMUX_VERSION);
    const out = run(`ensure_user_tmux ""; ${chosen}`, { sha });
    const dir = path.join(tmuxHome(), 'current', 'bin');
    expect(out).toContain('NOTE tmux not found; installing one for this user alone (no root needed).');
    expect(out).toContain(`BIN=${dir}/tmux DIR=${dir}\n`);
    expect(out).toContain(`tmux ${TMUX_VERSION}\n`);
    expect(out).toContain(`PATH=${dir}:`);
    const log = calls();
    expect(log).toMatch(/^curl https:\/\/github\.com\/mamba-org\/micromamba-releases\/releases\/download\/[^/]+\/micromamba-linux-(64|aarch64)\n/);
    expect(log).toContain(`--no-rc`);
    expect(log).toContain(`--prefix ${path.join(tmuxHome(), TMUX_VERSION)} --override-channels --channel conda-forge ${CONDA_SPEC}\n`);
    expect(readlinkSync(path.join(tmuxHome(), 'current'))).toBe(TMUX_VERSION);
    expect(readlinkSync(path.join(home, '.local', 'bin', 'tmux'))).toBe(path.join(dir, 'tmux'));
  });

  it('with a machine tmux too old: installs its own, and leaves the machine’s and ~/.local/bin alone', async () => {
    const sha = await micromamba(TMUX_VERSION);
    await machineTmux('2.7');
    const out = run(`ensure_user_tmux ""; ${chosen}`, { sha });
    expect(out).toMatch(/NOTE The system's tmux \(2\.7, .*\) is too old; Hestia needs 3\.0 or newer/);
    expect(out).toContain(`DIR=${path.join(tmuxHome(), 'current', 'bin')}\n`);
    expect(out).toContain('NOTE Hestia uses its own tmux');
    expect(existsSync(path.join(home, '.local', 'bin', 'tmux'))).toBe(false);
  });

  it('keeps the one .env names while it is the pinned version, even with a newer machine tmux', async () => {
    const sha = await micromamba(TMUX_VERSION);
    run('ensure_user_tmux ""', { sha });
    await rm(path.join(home, 'calls'));
    await machineTmux('9.9');
    const dir = path.join(tmuxHome(), 'current', 'bin');
    expect(run(`ensure_user_tmux '${dir}'; ${chosen}`)).toContain(`DIR=${dir}\n`);
    expect(calls()).toBe('');
  });

  it('moves its own copy to a new pinned version, leaving the old one beside it', async () => {
    // What an install pinned to 3.7 left.
    await mkdir(path.join(tmuxHome(), '3.7', 'bin'), { recursive: true });
    await writeFile(path.join(tmuxHome(), '3.7', 'bin', 'tmux'), '#!/bin/sh\necho "tmux 3.7"\n');
    await chmod(path.join(tmuxHome(), '3.7', 'bin', 'tmux'), 0o755);
    await symlink('3.7', path.join(tmuxHome(), 'current'));

    const sha = await micromamba(TMUX_VERSION);
    const dir = path.join(tmuxHome(), 'current', 'bin');
    const out = run(`ensure_user_tmux '${dir}'; ${chosen}`, { sha });
    expect(out).toContain(`NOTE Moving this user's own tmux from 3.7 to ${TMUX_VERSION}`);
    expect(out).toContain(`tmux ${TMUX_VERSION}\n`);
    expect(readlinkSync(path.join(tmuxHome(), 'current'))).toBe(TMUX_VERSION);
    expect(existsSync(path.join(tmuxHome(), '3.7', 'bin', 'tmux'))).toBe(true);
  });

  it('finds its own copy again when .env lost track of it, through its own ~/.local/bin link too', async () => {
    const sha = await micromamba(TMUX_VERSION);
    run('ensure_user_tmux ""', { sha });
    await rm(path.join(home, 'calls'));
    await symlink(path.join(home, '.local', 'bin', 'tmux'), path.join(bin, 'tmux'));
    expect(run(`ensure_user_tmux ""; ${chosen}`)).toContain(`DIR=${path.join(tmuxHome(), 'current', 'bin')}\n`);
    expect(calls()).toBe('');
  });

  it('never runs a micromamba whose SHA-256 doesn’t match the pin', async () => {
    await micromamba(TMUX_VERSION);
    const out = run('ensure_user_tmux ""', { sha: '0'.repeat(64) });
    expect(out).toContain("DIE The SHA-256 of tmux's installer (micromamba) doesn't match; gave up without running it");
    expect(calls()).not.toContain('micromamba ');
    expect(existsSync(path.join(tmuxHome(), 'current'))).toBe(false);
  });

  it('says how to get tmux without root on a CPU with nothing to download', () => {
    const out = run('ensure_user_tmux ""', { arch: 'riscv64' });
    expect(out).toContain('DIE There is no ready-made tmux to download for this CPU (riscv64)');
    expect(out).toContain('without root by building it from github.com/tmux/tmux');
    expect(calls()).toBe('');
  });

  it('removes a tmux that doesn’t report the pinned version, and stops', async () => {
    const sha = await micromamba('1.0');
    const out = run('ensure_user_tmux ""', { sha });
    expect(out).toContain(`says it is 1.0, not ${TMUX_VERSION}; removed it`);
    expect(existsSync(path.join(tmuxHome(), TMUX_VERSION))).toBe(false);
  });
});

describe('remove_user_tmux_link', { timeout: 20_000 }, () => {
  it('removes only its own ~/.local/bin/tmux link', async () => {
    const sha = await micromamba(TMUX_VERSION);
    run('ensure_user_tmux ""', { sha });
    const link = path.join(home, '.local', 'bin', 'tmux');
    expect(run('remove_user_tmux_link')).toContain(`Removed ${link}`);
    expect(existsSync(link)).toBe(false);

    await symlink('/somewhere/else/tmux', link);
    run('remove_user_tmux_link');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });
});

describe('bin/hestia with this user’s own tmux', () => {
  it('puts HESTIA_TMUX_DIR first on PATH, so the command talks to the server with the same tmux', async () => {
    const api = path.join(home, 'api');
    await mkdir(path.join(api, 'bin'), { recursive: true });
    await writeFile(path.join(api, 'bin', 'hestia'), readFileSync(path.join(API_DIR, 'bin', 'hestia')));
    await chmod(path.join(api, 'bin', 'hestia'), 0o755);
    const node = path.join(home, 'fake-node');
    await writeFile(node, '#!/bin/sh\nprintf "%s" "$PATH"\n');
    await chmod(node, 0o755);
    const tmuxDir = path.join(tmuxHome(), 'current', 'bin');
    await writeFile(path.join(api, '.env'), `HESTIA_NODE_BIN=${node}\nHESTIA_TMUX_DIR=${tmuxDir}\n`);
    const out = execFileSync(path.join(api, 'bin', 'hestia'), ['status'], { env: { PATH: bin, HOME: home }, encoding: 'utf8' });
    expect(out).toBe(`${tmuxDir}:${bin}`);

    await writeFile(path.join(api, '.env'), `HESTIA_NODE_BIN=${node}\nHESTIA_TMUX_DIR=\n`);
    expect(execFileSync(path.join(api, 'bin', 'hestia'), ['status'], { env: { PATH: bin, HOME: home }, encoding: 'utf8' })).toBe(bin);
  });
});
