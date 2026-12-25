import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The one-line installer (install.sh at the repo root), run for real in sh
// against a release served from a temp folder over file://. The bundles
// here are stand-ins: their scripts/install.sh only records how it was
// called, so nothing is installed and no network is used. The releases are
// signed with a test key, so the script run is a copy with that key in
// place of the one written in it (EMBEDDED_RELEASE_PUBLIC_KEY).
const GET = path.resolve(import.meta.dirname, '..', '..', 'install.sh');
const PEM_BLOCK = /-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+?-----END PUBLIC KEY-----/;
const VERSION = 'v9.8.7';
const NAME = `hestia-${VERSION}`;

const signingPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (pair: typeof signingPair) => (pair.publicKey.export({ type: 'spki', format: 'pem' }) as string).trim();
let script: string;
let trustedKey: string;
let tmp: string;
let mirror: string;
let home: string;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'hestia-get-test-'));
  trustedKey = path.join(tmp, 'trusted-release.pem');
  await writeFile(trustedKey, `${pem(signingPair)}\n`);
  await embed(signingPair);
  mirror = path.join(tmp, 'mirror');
  home = path.join(tmp, 'hestia-home');
  await mkdir(path.join(mirror, VERSION), { recursive: true });
});

/** The script run from here on, with this key written in it. */
async function embed(pair: typeof signingPair): Promise<void> {
  const source = readFileSync(GET, 'utf8');
  expect(source).toMatch(PEM_BLOCK);
  script = path.join(tmp, 'install.sh');
  await writeFile(script, source.replace(PEM_BLOCK, pem(pair)));
}

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const STUB_INSTALLER = `#!/usr/bin/env bash
dir="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
printf '%s|%s\\n' "$dir" "$*" >>"$CALLS"
printf '%s\\n' "\${HESTIA_HOME:-}" >>"$CALLS.home"
[ "$1" = --deps-only ] && [ -n "\${FAIL_DEPS:-}" ] && exit 1
[ "$1" = --deps-only ] && mkdir -p "$dir/node_modules/express"
exit 0
`;

/** Packs a bundle (optionally doctored) and writes SHA256SUMS for it; `version` defaults to VERSION. */
async function publish(options: { extra?: (root: string) => Promise<void>; marker?: string; sums?: (hash: string) => string; alsoPack?: string[]; version?: string } = {}): Promise<void> {
  const version = options.version ?? VERSION;
  const name = `hestia-${version}`;
  const src = path.join(tmp, 'src', version);
  const root = path.join(src, name);
  await mkdir(path.join(root, 'scripts'), { recursive: true });
  await mkdir(path.join(mirror, version), { recursive: true });
  await writeFile(path.join(root, 'scripts', 'install.sh'), STUB_INSTALLER);
  await chmod(path.join(root, 'scripts', 'install.sh'), 0o755);
  await writeFile(path.join(root, '.hestia-release'), `${options.marker ?? version}\n`);
  await writeFile(path.join(root, 'package.json'), '{}\n');
  await options.extra?.(root);
  const bundle = path.join(mirror, version, `${name}.tar.gz`);
  execFileSync('tar', ['-czf', bundle, '-C', src, name, ...(options.alsoPack ?? [])]);
  const hash = createHash('sha256').update(readFileSync(bundle)).digest('hex');
  await writeFile(path.join(mirror, version, 'SHA256SUMS'), options.sums ? options.sums(hash) : `${hash}  ${name}.tar.gz\n`);
  await writeFile(path.join(mirror, version, 'SHA256SUMS.sig'), sign('sha256', readFileSync(path.join(mirror, version, 'SHA256SUMS')), signingPair.privateKey));
}

function get(args: string[] = [], env: Record<string, string> = {}) {
  const calls = path.join(tmp, 'calls');
  const result = spawnSync('sh', [script, ...args], {
    env: {
      PATH: process.env.PATH ?? '', HOME: tmp, TMPDIR: tmp,
      HESTIA_RELEASE_PUBLIC_KEY: trustedKey, HESTIA_VERSION: VERSION, HESTIA_DOWNLOAD_BASE: `file://${mirror}`, HESTIA_HOME: home, CALLS: calls,
      ...env,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const recorded = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [];
  return { status: result.status, out: result.stdout, err: result.stderr, calls: recorded };
}

describe.skipIf(!existsSync(GET))('the one-line installer', () => {
  it('verifies, prepares in a staging folder, switches over, then runs the bundle’s installer with the options given', async () => {
    await publish();
    const run = get(['--tailscale', '--bundled-node']);
    expect(run.err).toBe('');
    expect(run.status).toBe(0);
    const app = path.join(home, 'app');
    expect(run.calls).toEqual([
      `${home}/app.new|--deps-only --bundled-node`,
      `${app}|--skip-build --tailscale --bundled-node`,
    ]);
    expect(readFileSync(path.join(app, '.hestia-release'), 'utf8').trim()).toBe(VERSION);
    expect(existsSync(path.join(home, 'app.new'))).toBe(false);
    expect(existsSync(path.join(home, 'app.old'))).toBe(false);
  });

  it('downloads over https only (or file://, for tests), never redirected to anything else', async () => {
    await publish();
    for (const env of [{ HESTIA_DOWNLOAD_BASE: 'http://example.com/releases/download' }, { HESTIA_DOWNLOAD_BASE: 'ftp://example.com/x' }]) {
      const run = get([], env);
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('只能是 https:// 或 file://');
      expect(run.calls).toEqual([]);
    }
    const beta = get(['--channel', 'beta'], { HESTIA_VERSION: '', HESTIA_RELEASES_API: 'http://example.com/releases' });
    expect(beta.status).not.toBe(0);
    expect(beta.err).toContain('HESTIA_RELEASES_API 只能是 https:// 或 file://');
    // Every https download is held to https, TLS 1.2+, no redirect elsewhere.
    const source = readFileSync(GET, 'utf8');
    expect(source).toContain(`curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2`);
    expect(source.match(/^[^#\n]*\bcurl -f/gm)?.length).toBe(2);
  });

  it('an older release’s signed files, served under a newer version, are refused: SHA256SUMS names its version', async () => {
    await publish({ version: 'v9.8.6' });
    await mkdir(path.join(mirror, 'v9.9.0'), { recursive: true });
    for (const file of ['hestia-v9.8.6.tar.gz', 'SHA256SUMS', 'SHA256SUMS.sig']) await writeFile(path.join(mirror, 'v9.9.0', file === 'hestia-v9.8.6.tar.gz' ? 'hestia-v9.9.0.tar.gz' : file), readFileSync(path.join(mirror, 'v9.8.6', file)));
    const run = get([], { HESTIA_VERSION: 'v9.9.0' });
    expect(run.status).not.toBe(0);
    expect(run.err).toContain('SHA256SUMS 裡沒有 hestia-v9.9.0.tar.gz');
    expect(run.calls).toEqual([]);
  });

  it('passes --update-node to the step that picks the node, as well as to the bundle’s installer', async () => {
    await publish();
    const run = get(['--bundled-node', '--update-node']);
    expect(run.status).toBe(0);
    expect(run.calls).toEqual([
      `${home}/app.new|--deps-only --bundled-node --update-node`,
      `${path.join(home, 'app')}|--skip-build --bundled-node --update-node`,
    ]);
  });

  it('an upgrade keeps the install’s .env and .node-bin', async () => {
    await publish();
    const app = path.join(home, 'app');
    await mkdir(app, { recursive: true });
    await writeFile(path.join(app, '.env'), 'AUTH_USERNAME=me\n');
    await writeFile(path.join(app, '.node-bin'), '/opt/node/bin/node\n');
    await writeFile(path.join(app, 'stale.js'), 'from the old version');
    expect(get([], { HESTIA_NO_SETUP: '1' }).status).toBe(0);
    expect(readFileSync(path.join(app, '.env'), 'utf8')).toBe('AUTH_USERNAME=me\n');
    expect(readFileSync(path.join(app, '.node-bin'), 'utf8')).toBe('/opt/node/bin/node\n');
    expect(existsSync(path.join(app, 'stale.js'))).toBe(false);
  });

  it('an upgrade carries .env over as the link into the state folder it is, not as a copy', async () => {
    await publish();
    const app = path.join(home, 'app');
    const state = path.join(tmp, 'state');
    await mkdir(app, { recursive: true });
    await mkdir(state, { recursive: true });
    await writeFile(path.join(state, '.env'), 'AUTH_USERNAME=me\n');
    await symlink(path.join(state, '.env'), path.join(app, '.env'));
    expect(get([], { HESTIA_NO_SETUP: '1' }).status).toBe(0);
    expect(lstatSync(path.join(app, '.env')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(app, '.env'))).toBe(path.join(state, '.env'));
    expect(readFileSync(path.join(app, '.env'), 'utf8')).toBe('AUTH_USERNAME=me\n');
  });

  it('hands HESTIA_HOME on to the bundle’s installer, which puts a downloaded Node.js there too', async () => {
    await publish();
    expect(get().status).toBe(0);
    expect(readFileSync(path.join(tmp, 'calls.home'), 'utf8').trim().split('\n')).toEqual([home, home]);
  });

  it('HESTIA_NO_SETUP=1 stops before the bundle’s installer sets anything up', async () => {
    await publish();
    const run = get(['--tailscale'], { HESTIA_NO_SETUP: '1' });
    expect(run.status).toBe(0);
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toContain('--deps-only');
  });

  describe('the release public key', () => {
    const saved = () => path.join(home, 'release-public.pem');

    it('is the one written in the script on a first install, which saves it for the upgrades after', async () => {
      await publish();
      const run = get([], { HESTIA_RELEASE_PUBLIC_KEY: '', HESTIA_NO_SETUP: '1' });
      expect(run.err).toBe('');
      expect(run.status).toBe(0);
      expect(run.out).toContain('發布簽章驗證通過');
      expect(readFileSync(saved(), 'utf8').trim()).toBe(pem(signingPair));
      expect(statSync(saved()).mode & 0o777).toBe(0o644);
      expect(statSync(home).mode & 0o022).toBe(0);
    });

    it('is the saved one once there is one, saying so when it is not the one in the script', async () => {
      await publish();
      await mkdir(home, { recursive: true });
      await writeFile(saved(), `${pem(signingPair)}\n`);
      await embed(otherPair);
      const run = get([], { HESTIA_RELEASE_PUBLIC_KEY: '', HESTIA_NO_SETUP: '1' });
      expect(run.status).toBe(0);
      expect(run.out).toContain('和這個安裝器內建的不同');
      expect(readFileSync(saved(), 'utf8').trim()).toBe(pem(signingPair));
    });

    it('is HESTIA_RELEASE_PUBLIC_KEY when given, over the saved one and the one in the script', async () => {
      await publish();
      await mkdir(home, { recursive: true });
      await writeFile(saved(), `${pem(otherPair)}\n`);
      await embed(otherPair);
      const run = get([], { HESTIA_NO_SETUP: '1' });
      expect(run.status).toBe(0);
      expect(readFileSync(saved(), 'utf8').trim()).toBe(pem(otherPair));
    });

    it('a release the script’s own key can’t verify stops the install, and saves nothing', async () => {
      await publish();
      await embed(otherPair);
      const run = get([], { HESTIA_RELEASE_PUBLIC_KEY: '' });
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('發布簽章驗證失敗');
      expect(run.calls).toEqual([]);
      expect(existsSync(saved())).toBe(false);
    });

    it('the one in install.sh itself is a valid key with the fingerprint its comment gives', () => {
      const source = readFileSync(GET, 'utf8');
      const der = createPublicKey(source.match(PEM_BLOCK)![0]).export({ type: 'spki', format: 'der' });
      expect(source).toContain(`# ${createHash('sha256').update(der).digest('hex')}\n`);
    });
  });

  describe('the channel: stable (releases) or beta (pre-releases too)', () => {
    const BETA = 'v9.9.0-beta.10';
    // The API's list (newest first, pretty-printed as GitHub sends it), and
    // a curl that answers releases/latest with LATEST and fetches the rest.
    async function releases(tags: string[]): Promise<Record<string, string>> {
      const list = path.join(tmp, 'releases.json');
      await writeFile(list, JSON.stringify(tags.map((tag_name) => ({ tag_name, prerelease: tag_name.includes('-') })), null, 2));
      const bin = path.join(tmp, 'bin');
      await mkdir(bin, { recursive: true });
      const realCurl = execFileSync('sh', ['-c', 'command -v curl'], { encoding: 'utf8' }).trim();
      await writeFile(path.join(bin, 'curl'), `#!/bin/sh\ncase "$*" in *releases/latest*) printf 'https://github.com/x/releases/tag/%s' "$LATEST"; exit 0 ;; esac\nexec '${realCurl}' "$@"\n`);
      await chmod(path.join(bin, 'curl'), 0o755);
      return { PATH: `${bin}:${process.env.PATH ?? ''}`, HESTIA_RELEASES_API: `file://${list}`, HESTIA_VERSION: '' };
    }
    const installed = () => readFileSync(path.join(home, 'app', '.hestia-release'), 'utf8').trim();
    const saved = () => readFileSync(path.join(home, 'channel'), 'utf8').trim();

    it('--channel beta installs the newest of releases and betas, keeps the option from the bundle’s installer, and saves the channel', async () => {
      await publish({ version: BETA });
      const env = await releases(['v9.9.0-beta.2', VERSION, BETA, 'nightly']);
      const run = get(['--channel', 'beta', '--tailscale'], env);
      expect(run.err).toBe('');
      expect(run.status).toBe(0);
      expect(installed()).toBe(BETA);
      expect(run.calls.at(-1)).toBe(`${path.join(home, 'app')}|--skip-build --tailscale`);
      expect(saved()).toBe('beta');
    });

    it('later upgrades follow the saved channel, and move on to the release once it is out', async () => {
      await publish({ version: BETA });
      await publish({ version: 'v9.9.0' });
      expect(get(['--channel=beta'], await releases([BETA])).status).toBe(0);
      const run = get([], await releases(['v9.9.0', BETA]));
      expect(run.status).toBe(0);
      expect(installed()).toBe('v9.9.0');
      expect(saved()).toBe('beta');
    });

    it('back to stable never installs an older version: it waits, saying so, until stable catches up', async () => {
      await publish({ version: BETA });
      await publish({ version: 'v9.9.0' });
      const env = await releases([BETA, VERSION]);
      expect(get([], { ...env, HESTIA_RELEASE_CHANNEL: 'beta' }).status).toBe(0);
      const back = get(['--channel', 'stable'], { ...env, LATEST: VERSION });
      expect(back.status).toBe(0);
      expect(back.out).toContain('不降版');
      expect(installed()).toBe(BETA);
      expect(saved()).toBe('stable');
      const caughtUp = get([], { ...env, LATEST: 'v9.9.0' });
      expect(caughtUp.status).toBe(0);
      expect(installed()).toBe('v9.9.0');
    });

    it('a beta asked for by name installs without changing the channel', async () => {
      await publish({ version: BETA });
      const run = get([], { HESTIA_VERSION: BETA });
      expect(run.status).toBe(0);
      expect(installed()).toBe(BETA);
      expect(existsSync(path.join(home, 'channel'))).toBe(false);
    });

    it('HESTIA_CHANNEL, the old name, still picks the channel; HESTIA_RELEASE_CHANNEL wins over it', async () => {
      await publish({ version: BETA });
      const env = await releases([BETA, VERSION]);
      expect(get([], { ...env, HESTIA_CHANNEL: 'beta' }).status).toBe(0);
      expect(saved()).toBe('beta');
      expect(get([], { ...env, LATEST: VERSION, HESTIA_CHANNEL: 'beta', HESTIA_RELEASE_CHANNEL: 'stable' }).status).toBe(0);
      expect(saved()).toBe('stable');
    });

    it('refuses a channel other than stable or beta, and --channel without one', async () => {
      expect(get([], { HESTIA_RELEASE_CHANNEL: 'nightly' }).err).toContain('stable 或 beta');
      const run = get(['--channel']);
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('stable 或 beta');
    });
  });

  describe('refuses, leaving the current install alone', () => {
    async function withCurrentInstall(): Promise<string> {
      const app = path.join(home, 'app');
      await mkdir(app, { recursive: true });
      await writeFile(path.join(app, '.hestia-release'), 'v1.0.0\n');
      return app;
    }

    it('a substituted checksum even when the attacker also changed the bundle', async () => {
      await publish();
      await writeFile(path.join(mirror, VERSION, 'SHA256SUMS'), `${'0'.repeat(64)}  ${NAME}.tar.gz\n`);
      const run = get();
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('發布簽章驗證失敗');
      expect(run.calls).toEqual([]);
    });

    it('a missing detached signature', async () => {
      await publish();
      await rm(path.join(mirror, VERSION, 'SHA256SUMS.sig'));
      const run = get();
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('下載發布簽章失敗');
      expect(run.calls).toEqual([]);
    });

    it('a signature made by a different signer', async () => {
      await publish();
      const wrongKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
      await writeFile(path.join(mirror, VERSION, 'SHA256SUMS.sig'), sign('sha256', readFileSync(path.join(mirror, VERSION, 'SHA256SUMS')), wrongKey.privateKey));
      const run = get();
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('發布簽章驗證失敗');
      expect(run.calls).toEqual([]);
    });

    it('a HESTIA_RELEASE_PUBLIC_KEY that is not there', async () => {
      await publish();
      const run = get([], { HESTIA_RELEASE_PUBLIC_KEY: path.join(tmp, 'missing.pem') });
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('找不到 HESTIA_RELEASE_PUBLIC_KEY');
      expect(run.calls).toEqual([]);
    });

    it('a bundle whose SHA-256 does not match', async () => {
      await publish({ sums: () => `${'0'.repeat(64)}  ${NAME}.tar.gz\n` });
      const app = await withCurrentInstall();
      const run = get();
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('SHA-256 不符');
      expect(run.calls).toEqual([]);
      expect(readFileSync(path.join(app, '.hestia-release'), 'utf8')).toBe('v1.0.0\n');
    });

    it('SHA256SUMS without the bundle in it', async () => {
      await publish({ sums: (hash) => `${hash}  something-else.tar.gz\n` });
      const run = get();
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('SHA256SUMS 裡沒有');
    });

    it('a bundle with a link in it', async () => {
      await publish({ extra: (root) => symlink('/etc/passwd', path.join(root, 'passwd')) });
      const app = await withCurrentInstall();
      const run = get();
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('連結');
      expect(readFileSync(path.join(app, '.hestia-release'), 'utf8')).toBe('v1.0.0\n');
    });

    it('a bundle with anything outside its top folder', async () => {
      await publish({
        extra: async () => {
          await mkdir(path.join(tmp, 'src', VERSION, 'elsewhere'), { recursive: true });
          await writeFile(path.join(tmp, 'src', VERSION, 'elsewhere', 'x'), 'x');
        },
        alsoPack: ['elsewhere'],
      });
      const app = await withCurrentInstall();
      const run = get();
      expect(run.status).not.toBe(0);
      expect(run.err).toContain(`不在 ${NAME}/ 底下`);
      expect(readFileSync(path.join(app, '.hestia-release'), 'utf8')).toBe('v1.0.0\n');
    });

    it('a bundle that is not the version asked for', async () => {
      await publish({ marker: 'v0.0.1' });
      const run = get();
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('不是 Hestia');
    });

    it('a failed dependency install', async () => {
      await publish();
      const app = await withCurrentInstall();
      const run = get([], { FAIL_DEPS: '1' });
      expect(run.status).not.toBe(0);
      expect(run.err).toContain('原本的安裝沒有變動');
      expect(readFileSync(path.join(app, '.hestia-release'), 'utf8')).toBe('v1.0.0\n');
    });

    it('a version that is not vX.Y.Z or vX.Y.Z-beta.N', () => {
      for (const version of ['../../etc', 'v1.2.3-rc.1', 'v1.2.3-beta']) {
        const run = get([], { HESTIA_VERSION: version });
        expect(run.status).not.toBe(0);
        expect(run.err).toContain('vX.Y.Z');
      }
    });
  });
});
