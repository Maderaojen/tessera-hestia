import { execFileSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, ftruncateSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { opendir, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isWithin } from '@maderaojen/fs-guard';
import * as auth from '../../../src/auth/index.js';
import { HOST_FILES_CAPABILITY, HOST_FILES_DOWNLOAD_CAPABILITY, HOST_FILES_LIMITS, HOST_FILES_MKDIR_CAPABILITY, hostFolderNameProblem, type HostFileListing } from '../../../src/contract/hostFiles.js';
import { createHostFilesModule, type HostFilesOptions } from '../../../src/extensions/host-files/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import type { PlacesFs } from '../../../src/extensions/host-files/places.js';
import { createHostFilesSettingsStore } from '../../../src/extensions/host-files/settings.js';
import type { HostFilesHooks } from '../../../src/extensions/host-files/reader.js';
import { buildDeniedList, useDeniedPathsInput, type DeniedPathsInput } from '../../../src/denied-paths/index.js';
import { darwinPrivateData, linuxPrivateData } from '../../../src/host-platform/index.js';
import { PermissionPending } from '../../../src/host-platform/protected-folders.js';
import { createApp } from '../../../src/server.js';
import { STATE_DIR } from '../../../src/config.js';

// docs/specs/host-file-reads.md 「合併前必須有的測試」, one test (or one
// table) per row, against real files in a temporary home and state
// folder — never the real HOME (the denied list is made from the
// temporary home: useDeniedPathsInput).

const TOOL_TOKEN = 'tool-token-for-host-files-tests';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5c2e5d40000000049454e44ae426082', 'hex');
const MiB = 1024 * 1024;
// A private key's first line, put together so the file itself doesn't hold
// one: the release's scan for secrets (scripts/lib/public-scan.sh) stops on it.
const KEY_BEGIN = ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' ');
const KEY_END = ['-----END OPENSSH', 'PRIVATE KEY-----'].join(' ');

let base: string;
let home: string;
let stateDir: string;
let work: string;
let project: string;
let login: string;
let socketServer: Server | null = null;
const lines: string[] = [];
const hooks: HostFilesHooks = {};

function write(file: string, content: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function sparse(file: string, size: number): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, 'w');
  ftruncateSync(fd, size);
  closeSync(fd);
}

const platformData = (home: string) => (process.platform === 'darwin' ? darwinPrivateData(home) : linuxPrivateData(home));

function deniedInput(overrides: Partial<DeniedPathsInput> = {}): Partial<DeniedPathsInput> {
  return { home, accountHomes: [], privateData: platformData(home), ...overrides };
}

function appWith(options: HostFilesOptions = {}) {
  const module = createHostFilesModule(createModuleHost(), {
    stateDir,
    hooks,
    ensure: async () => {},
    scope: { contains: async (real) => isWithin(real, project) },
    write: (line) => { lines.push(line); },
    ...options,
  });
  return { module, app: createApp({ modules: [module] }) };
}

let app: ReturnType<typeof createApp>;
const q = (target: string) => `path=${encodeURIComponent(target)}`;
const get = (endpoint: string, target: string, token = login) => request(app).get(`/api/host-files/${endpoint}?${q(target)}`).set('Authorization', token);

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-host-files-')));
  home = path.join(base, 'home');
  stateDir = path.join(base, 'state');
  work = path.join(home, 'work');
  project = path.join(home, 'proj');
  write(path.join(home, '.ssh/id_ed25519'), `${KEY_BEGIN}\nx\n`);
  write(path.join(home, '.netrc'), 'machine x password y');
  write(path.join(home, '.aws/credentials'), '[default]');
  write(path.join(work, 'notes.md'), '# notes\n');
  write(path.join(work, 'pic.png'), PNG);
  write(path.join(work, 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  write(path.join(work, 'page.html'), '<script>alert(1)</script>');
  write(path.join(work, '.env'), 'SECRET=1');
  write(path.join(work, '.env.example'), 'SECRET=');
  write(path.join(work, 'server.pem'), 'pem');
  write(path.join(work, 'id_rsa'), 'key');
  write(path.join(work, 'deploy'), `${KEY_BEGIN}\nabc\n${KEY_END}\n`);
  write(path.join(work, 'blob.dat'), Buffer.from([1, 0, 2, 3]));
  write(path.join(work, 'exact.txt'), Buffer.alloc(MiB, 0x61));
  write(path.join(work, 'over.txt'), Buffer.alloc(MiB + 1, 0x61));
  sparse(path.join(work, 'huge.png'), 21 * MiB);
  write(path.join(project, 'src/a.ts'), 'export const a = 1;\n');
  symlinkSync(path.join(home, '.ssh/id_ed25519'), path.join(work, 'key-link'));
  symlinkSync(path.join(home, '.ssh'), path.join(work, 'ssh-link'));
  symlinkSync(path.join(work, 'notes.md'), path.join(work, 'notes-link'));
  symlinkSync(path.join(work, 'nowhere'), path.join(work, 'broken-link'));
  linkSync(path.join(home, '.netrc'), path.join(work, 'netrc-copy'));
  execFileSync('mkfifo', [path.join(work, 'pipe')]);
  mkdirSync(path.join(home, 'many'));
  for (let index = 0; index < 3001; index += 1) writeFileSync(path.join(home, 'many', `f${index}.txt`), '');
});

afterAll(() => {
  socketServer?.close();
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  useDeniedPathsInput(deniedInput());
  login = `Bearer ${auth.issueSessionToken()}`;
  auth.__setLocalToolTokenForTests(TOOL_TOKEN);
  rmSync(path.join(stateDir, 'host-files.json'), { force: true });
  lines.length = 0;
  for (const key of Object.keys(hooks) as (keyof HostFilesHooks)[]) delete hooks[key];
  ({ app } = appWith());
});

afterEach(() => {
  auth.__setLocalToolTokenForTests(null);
  useDeniedPathsInput(null);
});

describe('who may call', () => {
  it('no token: 401 not_authenticated', async () => {
    const res = await request(app).get(`/api/host-files/list?${q(work)}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('not_authenticated');
  });

  it('the local tool token: 403 login_required on the reads and the setting, which stays as it was', async () => {
    for (const endpoint of ['list', 'content', 'raw']) {
      const res = await request(app).get(`/api/host-files/${endpoint}?${q(endpoint === 'list' ? work : path.join(work, endpoint === 'raw' ? 'pic.png' : 'notes.md'))}`).set('X-Hestia-Token', TOOL_TOKEN);
      expect([endpoint, res.status, res.body.code]).toEqual([endpoint, 403, 'login_required']);
    }
    const put = await request(app).put('/api/host-files/settings').set('X-Hestia-Token', TOOL_TOKEN).send({ outsideProjects: false });
    expect(put.status).toBe(403);
    expect((await request(app).get('/api/host-files/settings').set('Authorization', login)).body).toEqual({ outsideProjects: true });
  });

  it('a token in the URL or a cookie: 401 (only the Authorization header counts)', async () => {
    const token = login.slice('Bearer '.length);
    expect((await request(app).get(`/api/host-files/list?${q(work)}&token=${token}`)).status).toBe(401);
    expect((await request(app).get(`/api/host-files/list?${q(work)}`).set('Cookie', `token=${token}`)).status).toBe(401);
  });
});

describe('the path as sent', () => {
  it.each([
    ['relative', 'work/notes.md'], ['~', '~/x'], ['file://', 'file:///x'], ['NUL', '/a\0b'],
    ['over 4096 bytes', `/${'a/'.repeat(2100)}`], ['a segment over 255 bytes', `/${'a'.repeat(256)}`],
    ['..', '/home/me/proj/../.ssh/id_ed25519'], ['.', '/x/./y'], ['an empty segment', '/x//y'],
  ])('%s: 400 invalid_request', async (_name, target) => {
    const res = await get('content', target);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('given twice: 400 invalid_request', async () => {
    const res = await request(app).get(`/api/host-files/content?${q(work)}&${q(work)}`).set('Authorization', login);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });
});

describe('the denied list', () => {
  it('~/.ssh/id_ed25519 (content, raw) and ~/.ssh (list): 403 path_forbidden, reason denied, lockable', async () => {
    for (const [endpoint, target] of [['content', path.join(home, '.ssh/id_ed25519')], ['raw', path.join(home, '.ssh/x.png')], ['list', path.join(home, '.ssh')]] as const) {
      const res = await get(endpoint, target);
      expect([endpoint, res.status, res.body.code, res.body.params]).toEqual([endpoint, 403, 'path_forbidden', { reason: 'denied', lockable: 'true' }]);
    }
  });

  it('Hestia\'s own state is always blocked, never lockable', async () => {
    for (const target of [path.join(STATE_DIR, 'session-tokens.json'), path.join(home, '.config/madera/keys/x.p12')]) {
      const res = await get('content', target);
      expect([target, res.status, res.body.params]).toEqual([target, 403, { reason: 'denied' }]);
    }
    expect((await get('list', path.join(home, '.config/madera'))).body.params).toEqual({ reason: 'denied' });
  });

  for (const [platform, data] of [['darwin', darwinPrivateData], ['linux', linuxPrivateData]] as const) {
    it(`every entry of the ${platform} list: 403 path_forbidden`, async () => {
      const input = { ...deniedInput({ privateData: data(home), accountHomes: [path.join(home, 'acct')] }), stateDir: path.join(base, 'hestia-state'), maderaHome: path.join(home, '.config/madera'), dialogueRoot: path.join(base, 'archive'), cwd: path.join(base, 'api'), codexHome: path.join(home, '.codex') } as DeniedPathsInput;
      useDeniedPathsInput(input);
      const entries = buildDeniedList(input);
      expect(entries.length).toBeGreaterThan(40);
      for (const entry of entries) {
        const res = await get('content', path.join(entry.path, 'x'));
        expect([entry.path, res.status, res.body.code]).toEqual([entry.path, 403, 'path_forbidden']);
        expect([entry.path, res.body.params?.lockable]).toEqual([entry.path, entry.tier === 'locked' ? 'true' : undefined]);
      }
    });
  }

  it('a symlink in a plain folder to ~/.ssh/id_ed25519: content 403; listed as target blocked', async () => {
    expect((await get('content', path.join(work, 'key-link'))).body).toMatchObject({ code: 'path_forbidden', params: { reason: 'denied' } });
    const listing = (await get('list', work)).body as HostFileListing;
    expect(listing.entries.find((entry) => entry.name === 'key-link')).toMatchObject({ type: 'symlink', target: 'blocked', blocked: true, lockable: true });
    expect(listing.entries.find((entry) => entry.name === 'notes-link')).toMatchObject({ type: 'symlink', target: 'file' });
    expect(listing.entries.find((entry) => entry.name === 'broken-link')).toMatchObject({ type: 'symlink', target: 'broken' });
  });

  it('a symlink to the ~/.ssh folder, then <link>/id_ed25519: 403', async () => {
    const res = await get('content', path.join(work, 'ssh-link/id_ed25519'));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('path_forbidden');
  });

  it('case variants: ~/.SSH/id_ed25519, ~/LIBRARY/Keychains: 403', async () => {
    useDeniedPathsInput(deniedInput({ privateData: darwinPrivateData(home) }));
    for (const target of [path.join(home, '.SSH/id_ed25519'), path.join(home, 'LIBRARY/Keychains/login.keychain-db'), path.join(home, '.Ssh')]) {
      const res = await get('content', target);
      expect([target, res.status, res.body.code]).toEqual([target, 403, 'path_forbidden']);
    }
  });

  it('a denied folder\'s name in Unicode\'s decomposed form (NFD): 403', async () => {
    useDeniedPathsInput(deniedInput({ privateData: [{ path: path.join(home, 'Café'), kind: 'private' }] }));
    const res = await get('content', path.join(home, 'Café/x.txt'));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('path_forbidden');
  });

  it.runIf(process.platform === 'darwin' && existsSync('/System/Volumes/Data'))('macOS: the firmlink path /System/Volumes/Data… to ~/.ssh/x: 403', async () => {
    const firmlink = path.join('/System/Volumes/Data', home, '.ssh/id_ed25519');
    expect(existsSync(firmlink)).toBe(true);
    const res = await get('content', firmlink);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'path_forbidden', params: { reason: 'denied' } });
    expect((await get('list', path.join('/System/Volumes/Data', home, '.ssh'))).status).toBe(403);
  });

  it('a hard link to a denied file (~/.netrc) in a plain folder: 403', async () => {
    const res = await get('content', path.join(work, 'netrc-copy'));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('path_forbidden');
    const listing = (await get('list', work)).body as HostFileListing;
    expect(listing.entries.find((entry) => entry.name === 'netrc-copy')).toMatchObject({ blocked: true, lockable: true });
  });

  it('/dev/zero, and Linux\'s /proc/self/environ: 403', async () => {
    expect((await get('content', '/dev/zero')).body.code).toBe('path_forbidden');
    useDeniedPathsInput(deniedInput({ privateData: linuxPrivateData(home) }));
    expect((await get('content', '/proc/self/environ')).body.code).toBe('path_forbidden');
  });
});

describe('likely secrets', () => {
  it('.env, server.pem, id_rsa: listed sensitive (lockable); content and raw 403 path_sensitive', async () => {
    const listing = (await get('list', work)).body as HostFileListing;
    for (const name of ['.env', 'server.pem', 'id_rsa']) {
      const entry = listing.entries.find((candidate) => candidate.name === name);
      expect(entry).toMatchObject({ sensitive: true, lockable: true, type: 'file' });
      expect(entry?.modifiedAt).toBeUndefined();
      const res = await get('content', path.join(work, name));
      expect([name, res.status, res.body.code]).toEqual([name, 403, 'path_sensitive']);
    }
    write(path.join(work, 'secrets.png'), PNG);
    expect((await get('raw', path.join(work, 'secrets.png'))).body.code).toBe('path_sensitive');
  });

  it('.env.example can be read', async () => {
    const res = await get('content', path.join(work, '.env.example'));
    expect(res.status).toBe(200);
    expect(res.body.text).toBe('SECRET=');
  });

  it('a plain name (deploy) holding an OpenSSH private key: content 403 path_sensitive', async () => {
    const res = await get('content', path.join(work, 'deploy'));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('path_sensitive');
  });
});

describe('not regular files', () => {
  it('a FIFO: not listed; content 400 path_not_a_file at once', async () => {
    const listing = (await get('list', work)).body as HostFileListing;
    expect(listing.entries.some((entry) => entry.name === 'pipe')).toBe(false);
    const started = Date.now();
    const res = await get('content', path.join(work, 'pipe'));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('path_not_a_file');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('a Unix socket: not listed; content 400 path_not_a_file', async () => {
    // A socket's path has a short limit (104 bytes on macOS).
    const socket = path.join(base, 's.sock');
    socketServer = createServer();
    await new Promise<void>((resolve) => socketServer!.listen(socket, resolve));
    const listing = (await get('list', base)).body as HostFileListing;
    expect(listing.entries.some((entry) => entry.name === 's.sock')).toBe(false);
    const res = await get('content', socket);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('path_not_a_file');
  });

  it('a folder: content 400 path_not_a_file; a file: list 400 path_not_a_directory', async () => {
    expect((await get('content', work)).body.code).toBe('path_not_a_file');
    expect((await get('list', path.join(work, 'notes.md'))).body.code).toBe('path_not_a_directory');
  });
});

describe('changed between the check and the read', () => {
  it('swapped for a symlink into ~/.ssh after the check, before the open: 403, nothing sent', async () => {
    const file = path.join(work, 'swap.txt');
    write(file, 'plain');
    hooks.afterCheck = () => {
      rmSync(file);
      symlinkSync(path.join(home, '.ssh/id_ed25519'), file);
    };
    const res = await get('content', file);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('path_forbidden');
    expect(['changed', 'denied']).toContain(res.body.params.reason);
    expect(res.body.text).toBeUndefined();
  });

  it('a folder above it swapped for a symlink after the check: 403 reason changed, from every read of a file', async () => {
    const folder = path.join(work, 'swap-folder');
    const elsewhere = path.join(work, 'swap-elsewhere');
    write(path.join(folder, 'a.png'), PNG);
    write(path.join(elsewhere, 'a.png'), Buffer.concat([PNG, Buffer.from('other')]));
    const swap = () => {
      renameSync(folder, `${folder}.old`);
      symlinkSync(elsewhere, folder);
    };
    for (const when of ['afterCheck', 'afterOpen'] as const) {
      for (const endpoint of ['content', 'raw', 'download']) {
        hooks[when] = swap;
        const res = await get(endpoint, path.join(folder, 'a.png'));
        delete hooks[when];
        rmSync(folder);
        renameSync(`${folder}.old`, folder);
        expect([when, endpoint, res.status, res.body.code, res.body.params]).toEqual([when, endpoint, 403, 'path_forbidden', { reason: 'changed' }]);
      }
    }
  });

  it('the path replaced by another file after the open: 403 reason changed', async () => {
    const file = path.join(work, 'replace.txt');
    write(file, 'first');
    hooks.afterOpen = () => {
      renameSync(file, `${file}.old`);
      writeFileSync(file, 'second');
    };
    const res = await get('content', file);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'path_forbidden', params: { reason: 'changed' } });
  });
});

describe('limits', () => {
  it('a folder of 3001: 200, 3000 entries, truncated limit', async () => {
    // The listing's clock stands still, so a busy machine can't reach the deadline
    // before the limit (that case is the busy-machine test below). The router's
    // backstop is listTimeoutMs + 1 s of real time; a long limit keeps it away too.
    ({ app } = appWith({ limits: { listTimeoutMs: 60_000 }, now: () => 0 }));
    const res = await get('list', path.join(home, 'many'));
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(HOST_FILES_LIMITS.listEntries);
    expect(res.body.truncated).toBe('limit');
  });

  it('a slow folder: 200 with what was read, truncated timeout, within the time', async () => {
    // Each entry takes 20 ms on the listing's own clock.
    let clock = 0;
    ({ app } = appWith({ limits: { listTimeoutMs: 300 }, now: () => clock }));
    hooks.listEntry = () => { clock += 20; };
    const started = Date.now();
    const res = await get('list', path.join(home, 'many'));
    expect(res.status).toBe(200);
    expect(res.body.truncated).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('a folder of 3001 on a busy machine: the deadline comes first, so fewer entries, truncated timeout (never looks complete)', async () => {
    // What happened on quasar under load (2387 of 3000): 2 ms per entry against the
    // 5 s default reaches the deadline after 2500 entries, before the 3000 limit.
    let clock = 0;
    ({ app } = appWith({ limits: { listTimeoutMs: 5000 }, now: () => clock }));
    hooks.listEntry = () => { clock += 2; };
    const res = await get('list', path.join(home, 'many'));
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(2500);
    expect(res.body.truncated).toBe('timeout');
  });

  it('a 21 MiB .png: raw 413 path_too_large, limit "20 MiB"', async () => {
    const res = await get('raw', path.join(work, 'huge.png'));
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: 'path_too_large', params: { limit: '20 MiB', size: String(21 * MiB) } });
  });

  it('1 MiB + 1 byte of text: 200 tooLarge, text null; exactly 1 MiB: the whole text', async () => {
    const over = await get('content', path.join(work, 'over.txt'));
    expect(over.status).toBe(200);
    expect(over.body).toMatchObject({ tooLarge: true, text: null, size: MiB + 1 });
    const exact = await get('content', path.join(work, 'exact.txt'));
    expect(exact.status).toBe(200);
    expect(exact.body.text).toHaveLength(MiB);
  });

  it('a binary file (a NUL early on): 200 binary', async () => {
    const res = await get('content', path.join(work, 'blob.dat'));
    expect(res.body).toMatchObject({ binary: true, text: null, path: path.join(work, 'blob.dat'), absolute: path.join(work, 'blob.dat'), rev: null });
  });

  it('.svg, .html: raw 415 unsupported_media; content 200 with the source', async () => {
    for (const name of ['drawing.svg', 'page.html']) {
      const raw = await get('raw', path.join(work, name));
      expect([name, raw.status, raw.body.code]).toEqual([name, 415, 'unsupported_media']);
      const text = await get('content', path.join(work, name));
      expect(text.status).toBe(200);
      expect(text.body.text).toContain('<script>');
    }
  });

  it('raw .png: 200 with the allowed type, attachment, nosniff, CSP sandbox, no-store', async () => {
    const res = await get('raw', path.join(work, 'pic.png')).buffer(true);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['content-disposition']).toBe("attachment; filename*=UTF-8''pic.png");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.compare(res.body as Buffer, PNG)).toBe(0);
    expect((await get('list', work)).headers['cache-control']).toBe('private, no-store');
  });

  it('the 121st list in a minute: 429 rate_limited with Retry-After; content is counted apart', async () => {
    for (let index = 0; index < HOST_FILES_LIMITS.listPerMinute; index += 1) expect((await get('list', project)).status).toBe(200);
    const res = await get('list', project);
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('rate_limited');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.body.params.retryAfter).toBe(res.headers['retry-after']);
    expect((await get('content', path.join(work, 'notes.md'))).status).toBe(200);
  });

  it('fewer at once than Node has file threads: one per login, two in all; the next waits, then 429', async () => {
    // The backend's whole budget stays below libuv's pool of 4 (§6).
    expect(HOST_FILES_LIMITS.concurrentTotal).toBeLessThan(4);
    expect(HOST_FILES_LIMITS.concurrentPerLogin).toBeLessThanOrEqual(HOST_FILES_LIMITS.concurrentTotal);
    ({ app } = appWith({ limits: { concurrencyWaitMs: 300 } }));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // Reads that got a slot (they wait on `held`), and who waits for how many.
    let reads = 0;
    const waiting: Array<[number, () => void]> = [];
    hooks.beforeRead = () => {
      reads += 1;
      for (const [count, go] of waiting) if (reads >= count) go();
      return held;
    };
    const readsHolding = (count: number) => new Promise<void>((resolve) => { if (reads >= count) resolve(); else waiting.push([count, resolve]); });
    const other = `Bearer ${auth.issueSessionToken()}`;
    const third = `Bearer ${auth.issueSessionToken()}`;
    const first = get('content', path.join(work, 'notes.md')).then((res) => res);
    await readsHolding(1);
    // The same login's second: its one slot is taken.
    const sameLogin = await get('content', path.join(work, 'notes.md'));
    expect(sameLogin.status).toBe(429);
    const second = get('content', path.join(work, 'notes.md'), other).then((res) => res);
    await readsHolding(2);
    // A third login: both of the backend's slots are taken.
    const started = Date.now();
    const refused = await get('content', path.join(work, 'notes.md'), third);
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe('rate_limited');
    expect(refused.headers['retry-after']).toBeDefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
  });

  it('a read stuck past its time: 504 path_read_timeout', async () => {
    ({ app } = appWith({ limits: { contentTimeoutMs: 200 } }));
    let release!: () => void;
    hooks.beforeRead = () => new Promise<void>((resolve) => { release = resolve; });
    const res = await get('content', path.join(work, 'notes.md'));
    expect(res.status).toBe(504);
    expect(res.body.code).toBe('path_read_timeout');
    release();
  });

  it.skipIf(process.getuid?.() === 0)('a file the system won\'t let it read (chmod 000; skipped as root, who reads anything): 403 os_denied', async () => {
    const file = path.join(work, 'closed.txt');
    write(file, 'x');
    chmodSync(file, 0);
    try {
      const res = await get('content', file);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'path_forbidden', params: { reason: 'os_denied' } });
    } finally {
      chmodSync(file, 0o600);
    }
  });

  it('a macOS guarded folder still asking (a fake): 503 path_permission_pending with folder', async () => {
    ({ app } = appWith({ ensure: async () => { throw new PermissionPending(path.join(home, 'Documents')); } }));
    const res = await get('content', path.join(work, 'notes.md'));
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'path_permission_pending', params: { folder: path.join(home, 'Documents') } });
  });
});

describe('the host setting 允許查看專案以外的檔案', () => {
  it('is on by default; off: outside a project 403 outside_projects, inside 200', async () => {
    expect((await request(app).get('/api/host-files/settings').set('Authorization', login)).body).toEqual({ outsideProjects: true });
    const put = await request(app).put('/api/host-files/settings').set('Authorization', login).send({ outsideProjects: false });
    expect(put.body).toEqual({ outsideProjects: false });
    const outside = await get('content', path.join(work, 'notes.md'));
    expect(outside.status).toBe(403);
    expect(outside.body).toMatchObject({ code: 'path_forbidden', params: { reason: 'outside_projects' } });
    expect((await get('list', work)).body.params).toEqual({ reason: 'outside_projects' });
    expect((await get('content', path.join(project, 'src/a.ts'))).status).toBe(200);
    expect((await get('list', project)).status).toBe(200);
  });

  it('two saves at once: both answer, the later one is what stays, no temporary file left', async () => {
    const dir = path.join(base, 'settings-race');
    const store = createHostFilesSettingsStore(dir, () => {});
    await store.load();
    const saves = await Promise.all([store.save({ outsideProjects: false }), store.save({ outsideProjects: true }), store.save({ outsideProjects: false })]);
    expect(saves).toEqual([{ outsideProjects: false }, { outsideProjects: true }, { outsideProjects: false }]);
    expect(JSON.parse(readFileSync(path.join(dir, 'host-files.json'), 'utf8'))).toEqual({ v: 1, outsideProjects: false });
    expect(readdirSync(dir)).toEqual(['host-files.json']);
    expect(await store.get()).toEqual({ outsideProjects: false });
  });

  it('a broken settings file reads as off, logged host_files.settings_unreadable', async () => {
    write(path.join(stateDir, 'host-files.json'), '{ not json');
    ({ app } = appWith());
    expect((await request(app).get('/api/host-files/settings').set('Authorization', login)).body).toEqual({ outsideProjects: false });
    expect(lines.some((line) => line.includes('host_files.settings_unreadable'))).toBe(true);
    expect((await get('content', path.join(work, 'notes.md'))).body.params).toEqual({ reason: 'outside_projects' });
  });
});

describe('the log and the counts', () => {
  it('a refusal: its reason and a 16-character hash, no path in clear, no contents; stats count it', async () => {
    const statsBefore = (await request(app).get('/api/host-files/stats').set('Authorization', login)).body;
    const target = path.join(home, '.ssh/id_ed25519');
    await get('content', target);
    const line = lines.find((entry) => entry.includes('blocked content'));
    expect(line).toMatch(/reason=denied path=[0-9a-f]{16} login=[0-9a-f]{8}$/);
    expect(line).not.toContain(target);
    expect(line).not.toContain('.ssh');
    expect(line).not.toContain('PRIVATE KEY');
    const stats = (await request(app).get('/api/host-files/stats').set('Authorization', login)).body;
    expect(stats.blocked.denied).toBe(statsBefore.blocked.denied + 1);
    await get('content', path.join(work, 'notes.md'));
    expect((await request(app).get('/api/host-files/stats').set('Authorization', login)).body.reads.content).toBe(stats.reads.content + 1);
  });

  it('the path hash is keyed: the same path hashes the same, the key stays in the state folder', async () => {
    await get('content', path.join(home, '.ssh/id_ed25519'));
    await get('content', path.join(home, '.ssh/id_ed25519'));
    const hashes = lines.filter((line) => line.includes('blocked content')).map((line) => /path=([0-9a-f]+)/.exec(line)?.[1]);
    expect(hashes[0]).toBe(hashes[1]);
    expect(existsSync(path.join(stateDir, 'host-files-log.key'))).toBe(true);
  });
});

describe('the extension', () => {
  it('loaded: GET /meta lists host_files', async () => {
    const res = await request(app).get('/api/meta').set('Authorization', login);
    expect(res.body.capabilities).toContain(HOST_FILES_CAPABILITY);
  });

  it('not loaded: no host_files in /meta, and the three reads are 404', async () => {
    const bare = createApp();
    expect((await request(bare).get('/api/meta').set('Authorization', login)).body.capabilities).not.toContain(HOST_FILES_CAPABILITY);
    for (const endpoint of ['list', 'content', 'raw']) {
      expect((await request(bare).get(`/api/host-files/${endpoint}?${q(work)}`).set('Authorization', login)).status).toBe(404);
    }
  });

  it('lists one level: folders first, sizes and times, the parent', async () => {
    const res = await get('list', home);
    expect(res.status).toBe(200);
    const listing = res.body as HostFileListing;
    expect(listing.parent).toBe(base);
    expect(listing.entries.find((entry) => entry.name === 'work')).toMatchObject({ type: 'dir', path: work });
    expect(listing.entries.find((entry) => entry.name === '.ssh')).toMatchObject({ type: 'dir', blocked: true, lockable: true });
    expect(listing.entries[0]?.type).toBe('dir');
    const notes = ((await get('list', work)).body as HostFileListing).entries.find((entry) => entry.name === 'notes.md');
    expect(notes).toMatchObject({ type: 'file', size: 8 });
    expect(typeof notes?.modifiedAt).toBe('string');
  });

  it('puts the folders\' marks (filesystem_marks) on folders only, never on a locked one', async () => {
    const host = createModuleHost();
    const asked: string[][] = [];
    host.files.folderMarks = async (_listed, folders) => {
      asked.push([...folders]);
      return new Map(folders.map((folder) => [folder, { repo: {} }]));
    };
    const module = createHostFilesModule(host, { stateDir, hooks, ensure: async () => {}, scope: { contains: async (real) => isWithin(real, project) }, write: () => {} });
    const res = await request(createApp({ modules: [module] })).get(`/api/host-files/list?${q(home)}`).set('Authorization', login);
    const entries = (res.body as HostFileListing).entries;
    expect(entries.find((entry) => entry.name === 'work')?.marks).toEqual({ repo: {} });
    expect(entries.find((entry) => entry.name === '.ssh')?.marks).toBeUndefined();
    expect(asked[0]).not.toContain(path.join(home, '.ssh'));
    expect(asked[0]).not.toContain(path.join(home, '.netrc'));
  });

  it('a host without the port: the listing as before', async () => {
    const host = createModuleHost();
    delete host.files.folderMarks;
    const module = createHostFilesModule(host, { stateDir, hooks, ensure: async () => {}, scope: { contains: async (real) => isWithin(real, project) }, write: () => {} });
    const res = await request(createApp({ modules: [module] })).get(`/api/host-files/list?${q(home)}`).set('Authorization', login);
    expect((res.body as HostFileListing).entries.every((entry) => entry.marks === undefined)).toBe(true);
  });
});

describe('the starting places (GET /places)', () => {
  it('the home, its Downloads, and each disk in the mount roots: real folders, not hidden, not symlinks, not denied, by name', async () => {
    const volumes = path.join(base, 'Volumes');
    const mnt = path.join(base, 'mnt');
    mkdirSync(path.join(home, 'Downloads'), { recursive: true });
    for (const disk of ['Backup 10', 'Backup 9', '.hidden']) mkdirSync(path.join(volumes, disk), { recursive: true });
    if (!existsSync(path.join(volumes, 'Startup'))) symlinkSync('/', path.join(volumes, 'Startup'));
    mkdirSync(path.join(mnt, 'share'), { recursive: true });
    write(path.join(mnt, 'not-a-disk.txt'), '');
    useDeniedPathsInput(deniedInput({ stateDir: path.join(mnt, 'share') }));
    ({ app } = appWith({ places: { home, mountRoots: [volumes, path.join(base, 'nowhere'), mnt] } }));
    const res = await request(app).get('/api/host-files/places').set('Authorization', login);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body).toEqual({
      home,
      places: [
        { kind: 'home', path: home, name: 'home' },
        { kind: 'downloads', path: path.join(home, 'Downloads'), name: 'Downloads' },
        { kind: 'volume', path: path.join(volumes, 'Backup 9'), name: 'Backup 9' },
        { kind: 'volume', path: path.join(volumes, 'Backup 10'), name: 'Backup 10' },
      ],
    });
  });

  it('a mount root that never answers (a fake slow disk): left out after its time, the other places come back', async () => {
    const stuck = path.join(base, 'stuck-mounts');
    const mnt = path.join(base, 'mnt-ok');
    mkdirSync(path.join(mnt, 'share'), { recursive: true });
    mkdirSync(path.join(home, 'Downloads'), { recursive: true });
    let unstick!: () => void;
    const hung = new Promise<void>((resolve) => { unstick = resolve; });
    const fs: PlacesFs = {
      opendir: async (target) => {
        if (target === stuck) { await hung; return (async function* () {})(); }
        return opendir(target);
      },
      stat: (target) => stat(target),
    };
    ({ app } = appWith({ limits: { placesTimeoutMs: 200, concurrencyWaitMs: 200 }, places: { home, mountRoots: [stuck, mnt], fs } }));
    const started = Date.now();
    const res = await request(app).get('/api/host-files/places').set('Authorization', login);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(res.status).toBe(200);
    expect(res.body.places).toEqual([
      { kind: 'home', path: home, name: 'home' },
      { kind: 'downloads', path: path.join(home, 'Downloads'), name: 'Downloads' },
      { kind: 'volume', path: path.join(mnt, 'share'), name: 'share' },
    ]);
    expect(lines.some((line) => line.includes('blocked list reason=timeout'))).toBe(true);
    // Asked again while it is still stuck: its slot is still held (one thread at most), so it is left out again.
    const again = await request(app).get('/api/host-files/places').set('Authorization', login);
    expect(again.body.places.map((place: { path: string }) => place.path)).toEqual([home, path.join(home, 'Downloads'), path.join(mnt, 'share')]);
    unstick();
  });

  it('no Downloads, no mount roots: the home alone; the tool token: 403', async () => {
    const bare = path.join(base, 'bare-home');
    mkdirSync(bare, { recursive: true });
    ({ app } = appWith({ places: { home: bare, mountRoots: [] } }));
    const res = await request(app).get('/api/host-files/places').set('Authorization', login);
    expect(res.body).toEqual({ home: bare, places: [{ kind: 'home', path: bare, name: 'bare-home' }] });
    const tool = await request(app).get('/api/host-files/places').set('X-Hestia-Token', TOOL_TOKEN);
    expect(tool.status).toBe(403);
  });
});

// 下載: one file as it is; a folder as a .zip.
describe('download and archive', () => {
  const binary = (req: request.Test) => req.buffer(true).parse((res, done) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });
  // The names and contents in a .zip, from its central directory.
  function unzip(zip: Buffer): Map<string, string> {
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const count = zip.readUInt16LE(end + 10);
    let at = zip.readUInt32LE(end + 16);
    const files = new Map<string, string>();
    for (let index = 0; index < count; index += 1) {
      const method = zip.readUInt16LE(at + 10);
      const compressed = zip.readUInt32LE(at + 20);
      const nameLength = zip.readUInt16LE(at + 28);
      const extra = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
      const offset = zip.readUInt32LE(at + 42);
      const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
      const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
      const data = zip.subarray(start, start + compressed);
      const bytes = method === 8 ? inflateRawSync(data) : data;
      // What a zip tool checks: the CRC and size the directory gives are the content's.
      expect(zip.readUInt32LE(at + 16), name).toBe(crc32(bytes));
      expect(zip.readUInt32LE(at + 24), name).toBe(bytes.length);
      files.set(name, bytes.toString('utf8'));
      at += 46 + nameLength + extra;
    }
    return files;
  }

  it('GET /meta lists host_files_download', async () => {
    const res = await request(app).get('/api/meta').set('Authorization', login);
    expect(res.body.capabilities).toContain(HOST_FILES_DOWNLOAD_CAPABILITY);
  });

  it('a file: 200, any kind, as an attachment; secrets, a private key\'s opening and folders refused', async () => {
    const res = await binary(get('download', path.join(work, 'notes.md')));
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe("attachment; filename*=UTF-8''notes.md");
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect((res.body as Buffer).toString('utf8')).toBe('# notes\n');
    expect((await get('download', path.join(work, '.env'))).body.code).toBe('path_sensitive');
    expect((await get('download', path.join(work, 'deploy'))).body.code).toBe('path_sensitive');
    expect((await get('download', path.join(home, '.ssh/id_ed25519'))).body.code).toBe('path_forbidden');
    expect((await get('download', work)).body.code).toBe('path_not_a_file');
  });

  it('a folder outside git: its files and folders, less secrets, symlinks, .git and node_modules', async () => {
    const pack = path.join(home, 'pack');
    write(path.join(pack, 'a.txt'), 'A');
    write(path.join(pack, 'sub/b.txt'), 'B');
    mkdirSync(path.join(pack, 'empty'), { recursive: true });
    write(path.join(pack, '.env'), 'SECRET=1');
    write(path.join(pack, 'deploy'), `${KEY_BEGIN}\nabc\n`);
    write(path.join(pack, 'node_modules/x/index.js'), 'x');
    write(path.join(pack, '.git/config'), '[core]');
    symlinkSync(path.join(home, '.ssh/id_ed25519'), path.join(pack, 'key-link'));
    const res = await binary(get('archive', pack));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe("attachment; filename*=UTF-8''pack.zip");
    const files = unzip(res.body as Buffer);
    expect([...files.keys()].sort()).toEqual(['pack/a.txt', 'pack/empty/', 'pack/sub/', 'pack/sub/b.txt']);
    expect(files.get('pack/sub/b.txt')).toBe('B');
    // .env by its name, at the look; deploy opens like a key and is left out as it is written.
    expect(res.headers['x-hestia-archive-skipped']).toBe('1');
    expect(res.headers['x-hestia-archive-files']).toBe('3');
  });

  it('a folder in a git work tree: what git lists, not what it ignores', async () => {
    const repo = path.join(home, 'repo');
    write(path.join(repo, '.gitignore'), 'dist/\n');
    write(path.join(repo, 'src/main.ts'), 'main');
    write(path.join(repo, 'dist/out.js'), 'built');
    write(path.join(repo, 'new.md'), 'untracked');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['add', '.gitignore', 'src/main.ts'], { cwd: repo });
    const files = unzip((await binary(get('archive', repo))).body as Buffer);
    expect([...files.keys()].sort()).toEqual(['repo/.gitignore', 'repo/new.md', 'repo/src/', 'repo/src/main.ts']);
  });

  it('more files than the limit: 413 download_too_large naming the file limit, before anything is sent', async () => {
    ({ app } = appWith({ limits: { archiveFiles: 2 } }));
    const res = await get('archive', path.join(home, 'many'));
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: 'download_too_large', params: { files: '2', count: '3' } });
    expect(res.body.params).not.toHaveProperty('limit');
  });

  it('more bytes than the limit: 413 download_too_large naming the size limit', async () => {
    ({ app } = appWith({ limits: { archiveBytes: 4, archiveLimitText: '4 B' } }));
    const res = await get('archive', project);
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: 'download_too_large', params: { limit: '4 B' } });
  });

  it('a denied folder, or a file: refused', async () => {
    expect((await get('archive', path.join(home, '.ssh'))).body.code).toBe('path_forbidden');
    expect((await get('archive', path.join(work, 'notes.md'))).body.code).toBe('path_not_a_directory');
  });
});

describe('a new folder (POST /folders)', () => {
  let made = '';
  const post = (body: object, token = login) => request(app).post('/api/host-files/folders').set('Authorization', token).send(body);
  beforeEach(() => { made = path.join(home, 'made'); rmSync(made, { recursive: true, force: true }); mkdirSync(made); });

  it('GET /meta lists host_files_mkdir', async () => {
    const res = await request(app).get('/api/meta').set('Authorization', login);
    expect(res.body.capabilities).toContain(HOST_FILES_MKDIR_CAPABILITY);
  });

  it('makes one empty folder: 201 with its path; the same name again is 409 path_exists', async () => {
    const res = await post({ parent: made, name: '新專案 2' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ path: path.join(made, '新專案 2'), name: '新專案 2' });
    expect(readdirSync(path.join(made, '新專案 2'))).toEqual([]);
    const again = await post({ parent: made, name: '新專案 2' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('path_exists');
    writeFileSync(path.join(made, 'a-file'), '');
    expect((await post({ parent: made, name: 'a-file' })).body.code).toBe('path_exists');
  });

  it('a name the host does not take: 400 invalid_request, nothing made', async () => {
    for (const name of ['', '  ', '.', '..', 'a/b', 'a\nb', 'x\u0000', 'é'.repeat(128)]) {
      expect(hostFolderNameProblem(name), JSON.stringify(name)).not.toBeNull();
      const res = await post({ parent: made, name });
      expect(res.status, JSON.stringify(name)).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    }
    expect(readdirSync(made)).toEqual([]);
    expect((await post({ parent: made })).status).toBe(400);
    expect((await post({ parent: 'relative', name: 'x' })).status).toBe(400);
    expect((await post({ parent: `${made}/../x`, name: 'x' })).status).toBe(400);
  });

  it('only with the login: none 401, the tool token 403', async () => {
    expect((await request(app).post('/api/host-files/folders').send({ parent: made, name: 'x' })).status).toBe(401);
    const tool = await request(app).post('/api/host-files/folders').set('X-Hestia-Token', TOOL_TOKEN).send({ parent: made, name: 'x' });
    expect(tool.status).toBe(403);
    expect(tool.body.code).toBe('login_required');
    expect(existsSync(path.join(made, 'x'))).toBe(false);
  });

  it('not in what is never read, not in likely secrets, not named like one', async () => {
    const inSsh = await post({ parent: path.join(home, '.ssh'), name: 'x' });
    expect(inSsh.status).toBe(403);
    expect(inSsh.body).toMatchObject({ code: 'path_forbidden', params: { reason: 'denied' } });
    expect((await post({ parent: path.join(work, 'ssh-link'), name: 'x' })).body.code).toBe('path_forbidden');
    expect((await post({ parent: STATE_DIR, name: 'x' })).body.code).toBe('path_forbidden');
    // A folder on the list, made in a plain one (the home's own .gnupg, .aws…).
    expect((await post({ parent: home, name: '.gnupg' })).body.code).toBe('path_forbidden');
    expect(existsSync(path.join(home, '.gnupg'))).toBe(false);
    mkdirSync(path.join(made, '.git'));
    expect((await post({ parent: path.join(made, '.git'), name: 'hooks2' })).body.code).toBe('path_sensitive');
    expect((await post({ parent: made, name: '.ssh' })).body.code).toMatch(/path_forbidden|path_sensitive/);
  });

  it('a parent missing or a file: 404 path_not_found, 400 path_not_a_directory', async () => {
    expect((await post({ parent: path.join(made, 'nope'), name: 'x' })).body.code).toBe('path_not_found');
    expect((await post({ parent: path.join(work, 'notes.md'), name: 'x' })).body.code).toBe('path_not_a_directory');
  });

  it('允許查看專案以外的檔案 off: still made outside the projects (an empty folder shows nothing)', async () => {
    await request(app).put('/api/host-files/settings').set('Authorization', login).send({ outsideProjects: false });
    expect((await post({ parent: made, name: 'new' })).status).toBe(201);
  });

  it('counted apart: the 31st in a minute is 429; stats count what was made', async () => {
    for (let index = 0; index < HOST_FILES_LIMITS.foldersPerMinute; index += 1) expect((await post({ parent: made, name: `n${index}` })).status).toBe(201);
    const over = await post({ parent: made, name: 'over' });
    expect(over.status).toBe(429);
    expect((await get('list', made)).status).toBe(200);
    const stats = await request(app).get('/api/host-files/stats').set('Authorization', login);
    expect(stats.body.reads.folders).toBe(HOST_FILES_LIMITS.foldersPerMinute);
  });
});

// A chat's file links outside the session's folders (docs/specs/chat-file-links.md
// 「主機的檔案」): the module's fileRefs, by the same rules as content.
describe('fileRefs (chat links outside the session)', () => {
  it('a file anywhere the host reads (a temp folder like /var/folders): file, with its size', async () => {
    const { module } = appWith();
    expect(await module.fileRefs!(path.join(work, 'notes.md'))).toEqual({ status: 'file', size: 8 });
    // As a CLI writes it: the temp folder by its own name (macOS /var/folders/…, a symlink to /private/var).
    const temp = mkdtempSync(path.join(os.tmpdir(), 'hestia-ref-'));
    try {
      writeFileSync(path.join(temp, 'shot.png'), PNG);
      expect(await module.fileRefs!(path.join(temp, 'shot.png'))).toEqual({ status: 'file', size: PNG.length });
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('missing, a folder, a FIFO: missing or not_file', async () => {
    const { module } = appWith();
    expect(await module.fileRefs!(path.join(work, 'gone.md'))).toEqual({ status: 'missing' });
    expect(await module.fileRefs!(work)).toEqual({ status: 'not_file' });
    expect(await module.fileRefs!(path.join(work, 'pipe'))).toEqual({ status: 'not_file' });
  });

  it('the denied list, likely secrets and a symlink into them: blocked', async () => {
    const { module } = appWith();
    for (const target of [path.join(home, '.ssh/id_ed25519'), path.join(home, '.SSH/id_ed25519'), path.join(work, '.env'), path.join(work, 'key-link')]) {
      expect([target, await module.fileRefs!(target)]).toEqual([target, { status: 'blocked' }]);
    }
  });

  it('a path not as the host takes it (.., relative): null', async () => {
    const { module } = appWith();
    expect(await module.fileRefs!(`${work}/../work/notes.md`)).toBeNull();
    expect(await module.fileRefs!('work/notes.md')).toBeNull();
  });

  it('允許查看專案以外的檔案 off: null outside the projects, file inside', async () => {
    write(path.join(stateDir, 'host-files.json'), JSON.stringify({ v: 1, outsideProjects: false }));
    const { module } = appWith();
    expect(await module.fileRefs!(path.join(work, 'notes.md'))).toBeNull();
    expect(await module.fileRefs!(path.join(project, 'src/a.ts'))).toEqual({ status: 'file', size: 20 });
  });

  it("never asks a guarded folder's question: one not answered yet is null", async () => {
    const asked: string[] = [];
    const { module } = appWith({ ensure: async (target) => { asked.push(target); }, folderOf: (target) => (isWithin(target, work) ? work : null) });
    expect(await module.fileRefs!(path.join(work, 'notes.md'))).toBeNull();
    expect(asked).toEqual([]);
  });

  it('on another disk (a mount root): null, never looked at', async () => {
    const { module } = appWith({ places: { home, mountRoots: [work] } });
    expect(await module.fileRefs!(path.join(work, 'notes.md'))).toBeNull();
  });
});
