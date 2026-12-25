import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseLinkUrl, type ProjectLinkPlatform, type ProjectLinkSuggestion } from '../../contract/projectLinks.js';

// The links the host can find for a project by itself (docs/specs/
// project-links.md 「自動建議」), from its folders, read only when asked:
// - git: each remote of a repository there, as its web page when the host
//   is one whose pages are known (GitHub, GitLab, Bitbucket; an SSH host
//   alias like github-work counts as GitHub); any other remote is skipped.
// - sideload: the install page for each platform `sideload.json` builds,
//   on the install site this host is given (HESTIA_SIDELOAD_SITE; none set,
//   none suggested — the site's address is never written in the code).
// - package: package.json's `homepage`.
// - cloudflare: a site cloudflare.json declares (a DNS record's name in
//   its zone).
// Nothing is fetched from the network. A file that can't be read, or
// isn't what it should be, suggests nothing.

/** A file read this far at most. */
const MAX_FILE_BYTES = 256 * 1024;
/** Folders looked at, the primary one first. */
const MAX_FOLDERS = 4;

// A host named so is one of these: a real name (github.com, a company's
// gitlab.example.com) keeps its own pages; an SSH alias (no dot:
// github-work, set in ~/.ssh/config) is the service's own site.
const WEB_HOSTS: ReadonlyArray<{ match: RegExp; host: string }> = [
  { match: /^github(?:$|[-_.])/, host: 'github.com' },
  { match: /^gitlab(?:$|[-_.])/, host: 'gitlab.com' },
  { match: /^bitbucket(?:$|[-_.])/, host: 'bitbucket.org' },
];

/**
 * A git remote's address as the repository's web page, or null when its
 * host isn't one whose pages are known: `<user>@github.com:o/r.git`,
 * `<user>@github-work:o/r.git` (an SSH alias), `ssh://<user>@github.com/o/r`,
 * `https://<user>:<token>@github.com/o/r.git` → `https://github.com/o/r`.
 * Never keeps a user name or password.
 */
export function remoteWebUrl(remote: string): { url: string; name: string } | null {
  const text = remote.trim();
  let host: string;
  let repoPath: string;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(text);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (!['https:', 'http:', 'ssh:', 'git:', 'git+ssh:', 'ssh+git:'].includes(url.protocol)) return null;
    host = url.hostname;
    repoPath = url.pathname;
  } else if (scp) {
    host = scp[1]!;
    repoPath = scp[2]!;
  } else {
    return null;
  }
  const lower = host.toLowerCase();
  const known = WEB_HOSTS.find((entry) => entry.match.test(lower));
  if (!known || !/^[a-z0-9._-]+$/.test(lower)) return null;
  const webHost = lower.includes('.') ? lower : known.host;
  const parts = repoPath.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  if (parts.length < 2 || parts.some((part) => part === '.' || part === '..')) return null;
  const name = parts.join('/');
  return { url: `https://${webHost}/${parts.map(encodeURIComponent).join('/')}`, name };
}

export type SuggestionReaders = {
  /** The project's folders, its primary one first. */
  folders: string[];
  /** A folder's git remotes; null when it isn't a repository. */
  remotes(folder: string): Promise<{ name: string; url: string }[] | null>;
  /** A file's text, or null when it can't (or may not) be read. */
  readText(file: string): Promise<string | null>;
  /** The install site's address (HESTIA_SIDELOAD_SITE), or null. */
  sideloadSite: string | null;
};

function parseJson(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const SLUG = /^[a-z0-9][a-z0-9._-]*$/i;
const PLATFORM_SUFFIX: Record<ProjectLinkPlatform, string> = { ios: '', android: '-android', mac: '-mac' };

/** The install pages sideload.json's platforms get on the site at `site` (sideload's README: <slug>, <slug>-android, <slug>-mac). */
export function sideloadSuggestions(config: Record<string, unknown>, site: string): ProjectLinkSuggestion[] {
  const base = parseLinkUrl(site);
  if (!base || typeof config.slug !== 'string' || !SLUG.test(config.slug)) return [];
  const root = base.href.endsWith('/') ? base.href : `${base.href}/`;
  const appName = typeof config.name === 'string' && config.name.trim() ? config.name.trim() : config.slug;
  const out: ProjectLinkSuggestion[] = [];
  for (const platform of ['ios', 'android', 'mac'] as const) {
    const own = config[platform];
    if (typeof own !== 'object' || own === null) continue;
    const ownSlug = (own as { slug?: unknown }).slug;
    const slug = typeof ownSlug === 'string' && SLUG.test(ownSlug) ? ownSlug : `${config.slug}${PLATFORM_SUFFIX[platform]}`;
    const ownName = (own as { name?: unknown }).name;
    out.push({ key: `sideload:${slug}`, url: `${root}${encodeURIComponent(slug)}/`, source: 'sideload', name: typeof ownName === 'string' && ownName.trim() ? ownName.trim() : appName, platform });
  }
  return out;
}

/** cloudflare.json's sites: each DNS record's name in its zone (`@` the zone itself), as https. */
export function cloudflareSuggestions(config: Record<string, unknown>): ProjectLinkSuggestion[] {
  const zone = typeof config.zone === 'string' ? config.zone.trim().toLowerCase().replace(/\.$/, '') : '';
  if (!zone || !Array.isArray(config.dns)) return [];
  const out: ProjectLinkSuggestion[] = [];
  for (const record of config.dns) {
    if (typeof record !== 'object' || record === null) continue;
    const { type, name } = record as { type?: unknown; name?: unknown };
    if (typeof name !== 'string' || (typeof type === 'string' && !['A', 'AAAA', 'CNAME'].includes(type.toUpperCase()))) continue;
    const label = name.trim().toLowerCase().replace(/\.$/, '');
    const host = label === '@' || label === zone ? zone : label.endsWith(`.${zone}`) ? label : `${label}.${zone}`;
    if (!/^[a-z0-9.-]+$/.test(host) || host.includes('*')) continue;
    const url = `https://${host}/`;
    out.push({ key: `cloudflare:${host}`, url, source: 'cloudflare', name: host });
  }
  return out;
}

export async function findSuggestions(readers: SuggestionReaders): Promise<ProjectLinkSuggestion[]> {
  const found: ProjectLinkSuggestion[] = [];
  for (const folder of readers.folders.slice(0, MAX_FOLDERS)) {
    const remotes = await readers.remotes(folder).catch(() => null);
    for (const remote of remotes ?? []) {
      const web = remoteWebUrl(remote.url);
      if (web) found.push({ key: `git:${web.url.toLowerCase()}`, url: web.url, source: 'git', name: web.name });
    }
    const pkg = parseJson(await readers.readText(path.join(folder, 'package.json')));
    const homepage = typeof pkg?.homepage === 'string' ? parseLinkUrl(pkg.homepage) : null;
    if (homepage) found.push({ key: `package:${homepage.href}`, url: homepage.href, source: 'package', name: typeof pkg?.name === 'string' ? pkg.name : null });
    if (readers.sideloadSite) {
      const sideload = parseJson(await readers.readText(path.join(folder, 'sideload.json')));
      if (sideload) found.push(...sideloadSuggestions(sideload, readers.sideloadSite));
    }
    const cloudflare = parseJson(await readers.readText(path.join(folder, 'cloudflare.json')));
    if (cloudflare) found.push(...cloudflareSuggestions(cloudflare));
  }
  const seen = new Set<string>();
  return found.filter((suggestion) => !seen.has(suggestion.key) && !!seen.add(suggestion.key));
}

/** Reads a small text file, or null (missing, too large, not a file). */
export async function readSmallText(file: string): Promise<string | null> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}
