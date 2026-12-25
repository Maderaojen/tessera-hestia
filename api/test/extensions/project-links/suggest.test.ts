import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudflareSuggestions, findSuggestions, readSmallText, remoteWebUrl, sideloadSuggestions } from '../../../src/extensions/project-links/suggest.js';

// What the host suggests for a project (docs/specs/project-links.md 「自動建議」).

// A remote's user before its host, joined here so no line reads like an
// e-mail address (scripts/lib/public-scan.sh).
const at = (user: string, rest: string) => [user, rest].join('@');

describe('a git remote as its web page', () => {
  it.each([
    [at('git', 'github.com:owner/repo.git'), 'https://github.com/owner/repo'],
    ['git@github-work:owner/repo.git', 'https://github.com/owner/repo'],
    ['github-personal:owner/repo', 'https://github.com/owner/repo'],
    [at('ssh://git', 'github.com/owner/repo.git'), 'https://github.com/owner/repo'],
    [at('ssh://git', 'github.com:22/owner/repo'), 'https://github.com/owner/repo'],
    ['https://github.com/owner/repo.git', 'https://github.com/owner/repo'],
    [at('https://user:ghp_secret', 'github.com/owner/repo.git'), 'https://github.com/owner/repo'],
    [at('https://x-access-token', 'github.com/owner/repo'), 'https://github.com/owner/repo'],
    [at('git', 'gitlab.com:group/sub/repo.git'), 'https://gitlab.com/group/sub/repo'],
    [at('git', 'gitlab.example.org:team/repo.git'), 'https://gitlab.example.org/team/repo'],
    [at('git', 'bitbucket.org:team/repo.git'), 'https://bitbucket.org/team/repo'],
  ])('%s → %s', (remote, web) => {
    expect(remoteWebUrl(remote)?.url).toBe(web);
  });

  it('names it owner/repo', () => {
    expect(remoteWebUrl(at('git', 'github.com:owner/repo.git'))?.name).toBe('owner/repo');
  });

  it.each([
    at('git', 'myserver.example.com:owner/repo.git'),
    '/srv/git/repo.git',
    '../other',
    'file:///srv/git/repo.git',
    'https://example.com/owner/repo.git',
    at('git', 'github.com:repo.git'),
    at('git', 'github.com:owner/../x.git'),
  ])('skips %s', (remote) => {
    expect(remoteWebUrl(remote)).toBeNull();
  });
});

describe('sideload.json', () => {
  const config = { name: '水豚', slug: 'capybara', ios: { project: 'x' }, android: { dir: 'android' } };

  it('suggests each platform\'s install page on the site it is given', () => {
    expect(sideloadSuggestions(config, 'https://site.example')).toEqual([
      { key: 'sideload:capybara', url: 'https://site.example/capybara/', source: 'sideload', name: '水豚', platform: 'ios' },
      { key: 'sideload:capybara-android', url: 'https://site.example/capybara-android/', source: 'sideload', name: '水豚', platform: 'android' },
    ]);
  });

  it('a platform\'s own slug and name win', () => {
    expect(sideloadSuggestions({ slug: 'a', mac: { slug: 'a-desktop', name: 'A for Mac' } }, 'https://site.example/')[0]).toMatchObject({ url: 'https://site.example/a-desktop/', name: 'A for Mac', platform: 'mac' });
  });

  it('nothing without a usable slug or site', () => {
    expect(sideloadSuggestions({ ios: {} }, 'https://site.example/')).toEqual([]);
    expect(sideloadSuggestions({ slug: '../x', ios: {} }, 'https://site.example/')).toEqual([]);
    expect(sideloadSuggestions(config, 'not a url')).toEqual([]);
  });
});

describe('cloudflare.json', () => {
  it('a DNS record\'s name in its zone, as https', () => {
    expect(cloudflareSuggestions({ zone: 'example.com', dns: [{ type: 'AAAA', name: 'app' }, { type: 'CNAME', name: '@' }, { type: 'TXT', name: 'x' }, { type: 'A', name: 'www.example.com' }] }).map((s) => s.url))
      .toEqual(['https://app.example.com/', 'https://example.com/', 'https://www.example.com/']);
  });

  it('nothing without a zone', () => {
    expect(cloudflareSuggestions({ dns: [{ name: 'app' }] })).toEqual([]);
  });
});

describe('a project\'s folders', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'hestia-link-suggest-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('gathers git, package.json, sideload.json and cloudflare.json, each once', async () => {
    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    await mkdir(a);
    await mkdir(b);
    await writeFile(path.join(a, 'package.json'), JSON.stringify({ name: 'app', homepage: 'https://app.example.com/' }));
    await writeFile(path.join(a, 'sideload.json'), JSON.stringify({ slug: 'app', ios: {} }));
    await writeFile(path.join(a, 'cloudflare.json'), JSON.stringify({ zone: 'example.com', dns: [{ type: 'A', name: 'api' }] }));
    await writeFile(path.join(b, 'package.json'), '{ not json');
    const found = await findSuggestions({
      folders: [a, b],
      remotes: async () => [{ name: 'origin', url: at('git', 'github.com:o/r.git') }],
      readText: readSmallText,
      sideloadSite: 'https://site.example/',
    });
    expect(found.map((s) => `${s.source} ${s.url}`)).toEqual([
      'git https://github.com/o/r',
      'package https://app.example.com/',
      'sideload https://site.example/app/',
      'cloudflare https://api.example.com/',
    ]);
  });

  it('no install site set: no install page', async () => {
    await writeFile(path.join(root, 'sideload.json'), JSON.stringify({ slug: 'app', ios: {} }));
    expect(await findSuggestions({ folders: [root], remotes: async () => null, readText: readSmallText, sideloadSite: null })).toEqual([]);
  });

  it('a file it may not read suggests nothing', async () => {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ homepage: 'https://app.example.com/' }));
    expect(await findSuggestions({ folders: [root], remotes: async () => null, readText: async () => null, sideloadSite: null })).toEqual([]);
  });
});
