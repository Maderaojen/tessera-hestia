import type { HostSoftwareBulletin, HostSoftwareCheck, HostSoftwareUpdate } from '../../contract/hostMaintenance.js';
import type { TailscaleInstall } from '../../module-host/types.js';
import { compareVersions, leadingVersion } from './versions.js';

// What Tailscale publishes, and how this host's version stands against it.
// Two public files: the stable release's version
// (pkgs.tailscale.com/stable/?mode=json) and the security bulletins' feed
// (tailscale.com/security-bulletins/index.xml), whose every item says
// "fixed in Tailscale version X or newer".

export const TAILSCALE_RELEASES_URL = 'https://pkgs.tailscale.com/stable/?mode=json';
export const TAILSCALE_BULLETINS_URL = 'https://tailscale.com/security-bulletins/index.xml';

/** The stable release's version from the releases file; null when it has none. */
export function parseLatestRelease(json: unknown): string | null {
  const version = (json as { Version?: unknown } | null)?.Version;
  return typeof version === 'string' ? leadingVersion(version) : null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#039': "'" };
function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#039);/g, (_, name: string) => ENTITIES[name]);
}

function tag(item: string, name: string): string | null {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item);
  return match ? decode(match[1].trim()) : null;
}

/** `text` as an https link with a host, else null: the app opens a bulletin's link as it comes. */
function httpsLink(text: string | null): string | null {
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The feed's bulletins that name the Tailscale client version fixing them.
 * Those without one (a control-plane fix, nothing to update here) and
 * those about another component (libtailscale 0.x) are left out: the
 * client's versions start at 1. So are those whose link isn't https.
 */
export function parseBulletins(xml: string): HostSoftwareBulletin[] {
  const out: HostSoftwareBulletin[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const id = tag(item, 'title');
    const url = httpsLink(tag(item, 'link'));
    const description = tag(item, 'description') ?? '';
    const fixes = [...description.matchAll(/v?(\d+\.\d+\.\d+)\s+or\s+(?:newer|later)/g)]
      .map((match) => match[1])
      .filter((version) => Number(version.split('.')[0]) >= 1);
    if (!id || !url || fixes.length === 0) continue;
    const fixedIn = fixes.sort(compareVersions).at(-1)!;
    const date = tag(item, 'pubDate');
    const published = date ? new Date(date) : null;
    out.push({ id, url, fixedIn, publishedAt: published && !Number.isNaN(published.getTime()) ? published.toISOString() : null });
  }
  return out;
}

/** What Tailscale has published, as last learned. */
export type TailscalePublished = { latest: string | null; bulletins: HostSoftwareBulletin[] };

/** How the user (or Hestia) updates this install. */
export function tailscaleUpdate(install: TailscaleInstall, installScript: string): HostSoftwareUpdate {
  switch (install.source) {
    case 'hestia': return { by: 'hestia', command: `${installScript} --update-tailscale` };
    // Tailscale's own updater knows the package managers (apt, dnf, yum, …).
    case 'package': return { by: 'command', command: 'sudo tailscale update', root: true };
    case 'homebrew': return { by: 'command', command: 'brew upgrade tailscale', root: false };
    case 'app': return { by: 'app' };
  }
}

/** The check: this version against what's published. */
export function tailscaleCheck(installed: string | null, published: TailscalePublished | null, update: HostSoftwareUpdate | null): HostSoftwareCheck {
  const bulletins = installed && published
    ? published.bulletins
      .filter((bulletin) => compareVersions(installed, bulletin.fixedIn) < 0)
      .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || b.id.localeCompare(a.id))
    : [];
  const latest = published?.latest ?? null;
  const level = !installed || !latest
    ? 'unknown'
    : bulletins.length > 0
      ? 'security'
      : compareVersions(installed, latest) < 0 ? 'update' : 'current';
  return { id: 'tailscale', installed, latest, level, bulletins, update };
}
