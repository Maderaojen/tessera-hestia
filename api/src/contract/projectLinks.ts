// A project's important links (重要連結): the
// addresses the person keeps going back to for a project — its published
// site, the install page, the repository, a dashboard — apart from its
// notes, each a press away to open, copy or share. Optional and removable
// as a whole: a built-in module (api/src/extensions/project-links/) with its
// routes under /api/project-links; GET /meta lists PROJECT_LINKS_CAPABILITY
// while it is there. Kept per host (each host its own list).
//
// Versioned: PROJECT_LINKS_VERSION is the answers' format. Fields are only
// added within a version; an app reads a field it doesn't know as absent,
// and a suggestion source it doesn't know as a plain link.
//
// What a link's address says about itself (linkSecrets, linkReach,
// shareableUrl) is worked out here, once, for the host (warning when one is
// saved) and the app (the warning, the masked address, the share text):
// pure functions, no imports.

export const PROJECT_LINKS_MODULE_ID = 'project-links';
export const PROJECT_LINKS_CAPABILITY = 'project_links';
export type ProjectLinksCapability = typeof PROJECT_LINKS_CAPABILITY;
export const PROJECT_LINKS_VERSION = 1;

/** The longest title, note and address a link takes, and how many links a project keeps. */
export const PROJECT_LINK_TITLE_MAX = 120;
export const PROJECT_LINK_NOTE_MAX = 200;
export const PROJECT_LINK_URL_MAX = 2048;
export const PROJECT_LINKS_MAX = 100;

/**
 * One link. `note`: one line of the person's own about it (null without).
 * `pinned`: kept at the top of the list.
 */
export type ProjectLink = {
  id: string;
  title: string;
  url: string;
  note: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
};

/** GET /project-links/:projectId: its links in the order shown, the pinned ones first. */
export type ProjectLinksList = { version: typeof PROJECT_LINKS_VERSION; projectId: string; links: ProjectLink[] };

/**
 * POST /project-links/:projectId/links → 201 { link }. `position`: where in
 * the list it goes (an undone delete puts it back where it was); the end
 * when absent. `suggestion`: the suggestion it was added from, which then
 * isn't suggested again.
 */
export type NewProjectLink = { title: string; url: string; note?: string | null; pinned?: boolean; position?: number; suggestion?: string };
/** PATCH /project-links/:projectId/links/:linkId → { link }. */
export type UpdateProjectLink = { title?: string; url?: string; note?: string | null; pinned?: boolean };
/** Their answer. */
export type ProjectLinkSaved = { link: ProjectLink };
/** DELETE /project-links/:projectId/links/:linkId → the link and where it was, for 復原. */
export type ProjectLinkRemoved = { link: ProjectLink; position: number };
/** PUT /project-links/:projectId/order → ProjectLinksList: every link's id, in the order wanted (pinned ones stay first). */
export type ProjectLinksOrder = { ids: string[] };

/**
 * Where a suggestion came from: the repository's remote (`git`), the
 * install page of the host's install site (`sideload`, with the platform),
 * package.json's homepage (`package`), a site cloudflare.json declares
 * (`cloudflare`), a dev server shared to the tailnet (`dev-server`, the
 * app's own: a host never answers it).
 */
export type ProjectLinkSource = 'git' | 'sideload' | 'package' | 'cloudflare' | 'dev-server';
export type ProjectLinkPlatform = 'ios' | 'android' | 'mac';

/**
 * A link the host found for the project, never saved until the person adds
 * it. `key` names it for dismissing (stable while what it comes from is);
 * `name` is what the source calls it (the repository's owner/name, the
 * app's name), which the app words a title from.
 */
export type ProjectLinkSuggestion = {
  key: string;
  url: string;
  source: ProjectLinkSource;
  name: string | null;
  platform?: ProjectLinkPlatform;
};

/**
 * GET /project-links/:projectId/suggestions: those not already a link (by
 * address) nor dismissed; `dismissed` is every key dismissed, for the
 * app's own suggestions (dev servers) to be held to as well.
 */
export type ProjectLinkSuggestions = { version: typeof PROJECT_LINKS_VERSION; suggestions: ProjectLinkSuggestion[]; dismissed: string[] };
/** POST /project-links/:projectId/suggestions/dismissed → { dismissed }. */
export type DismissProjectLinkSuggestion = { key: string };
export type ProjectLinkSuggestionsDismissed = { dismissed: string[] };

/**
 * The codes the routes answer with besides the API's own (invalid_request,
 * not_found): `project_link_invalid_url` (not an http(s) address, or too
 * long), `project_link_not_found`, `project_links_full` (PROJECT_LINKS_MAX).
 */
export const PROJECT_LINKS_ERROR_CODES = ['project_link_invalid_url', 'project_link_not_found', 'project_links_full'] as const;
export type ProjectLinksErrorCode = (typeof PROJECT_LINKS_ERROR_CODES)[number];

// ── What an address says about itself ──

/** The address as a URL when it is an http(s) one within PROJECT_LINK_URL_MAX, else null. */
export function parseLinkUrl(value: string): URL | null {
  const text = value.trim();
  if (!text || text.length > PROJECT_LINK_URL_MAX) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

// A query (or fragment) parameter whose value is a credential: a token, a
// key, a signature, a password, a session — alone or as the end of a longer
// name (access_token, X-Amz-Signature, client-secret).
const SECRET_PARAM = /^(?:.*[_.-])?(?:token|auth|authorization|key|apikey|secret|sig|signature|password|passwd|pass|pwd|credential|credentials|session|sessionid|jwt)$/i;

/** Whether a query or fragment parameter's name says its value is a secret. */
export function isSecretParam(name: string): boolean {
  return SECRET_PARAM.test(name);
}

function fragmentParams(url: URL): URLSearchParams | null {
  const hash = url.hash.slice(1);
  return hash.includes('=') ? new URLSearchParams(hash) : null;
}

/**
 * What in the address looks like a secret: a user name or password before
 * the host (`user:pass@`, `token@`), and the names of the parameters that carry one.
 * Empty for an address that isn't one (nothing to warn about).
 */
export function linkSecrets(value: string): { userinfo: boolean; params: string[] } {
  const url = parseLinkUrl(value);
  if (!url) return { userinfo: false, params: [] };
  const params = new Set<string>();
  for (const [name, param] of url.searchParams) if (param && isSecretParam(name)) params.add(name);
  for (const [name, param] of fragmentParams(url) ?? []) if (param && isSecretParam(name)) params.add(name);
  // A token can be the user name alone (https://<token>@github.com/…).
  return { userinfo: !!(url.username || url.password), params: [...params] };
}

export function hasLinkSecret(value: string): boolean {
  const found = linkSecrets(value);
  return found.userinfo || found.params.length > 0;
}

const MASK = '•••';

/** The address as the list shows it: a password and every secret parameter's value as •••. */
export function maskLinkSecrets(value: string): string {
  const url = parseLinkUrl(value);
  if (!url || !hasLinkSecret(value)) return value;
  if (url.password) url.password = MASK;
  else if (url.username) url.username = MASK;
  for (const name of [...new Set(url.searchParams.keys())]) if (isSecretParam(name)) url.searchParams.set(name, MASK);
  const fragment = fragmentParams(url);
  if (fragment) {
    for (const name of [...new Set(fragment.keys())]) if (isSecretParam(name)) fragment.set(name, MASK);
    url.hash = fragment.toString();
  }
  try {
    return decodeURI(url.href);
  } catch {
    return url.href;
  }
}

/** The address as it may leave the device (the share sheet): without the password and the secret parameters. */
export function shareableUrl(value: string): string {
  const url = parseLinkUrl(value);
  if (!url || !hasLinkSecret(value)) return value;
  url.password = '';
  url.username = '';
  for (const name of [...new Set(url.searchParams.keys())]) if (isSecretParam(name)) url.searchParams.delete(name);
  const fragment = fragmentParams(url);
  if (fragment) {
    for (const name of [...new Set(fragment.keys())]) if (isSecretParam(name)) fragment.delete(name);
    url.hash = fragment.toString();
  }
  return url.href;
}

/**
 * Who can open the address: `anywhere`, or only from where it lives —
 * `tailnet` (a Tailscale name, *.ts.net, or a tailnet address 100.64/10),
 * `local` (this machine: localhost, 127/8, ::1, *.localhost) or `private`
 * (a private network: 10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7,
 * fe80::/10, *.local, *.internal, *.lan, a single-label name). An address
 * behind a sign-in (Cloudflare Access) can't be told from the address.
 */
export type LinkReach = 'anywhere' | 'tailnet' | 'local' | 'private';

function ipv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return null;
  const numbers = parts.map(Number);
  return numbers.every((n) => n <= 255) ? numbers : null;
}

export function linkReach(value: string): LinkReach {
  const url = parseLinkUrl(value);
  if (!url) return 'anywhere';
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.endsWith('.ts.net')) return 'tailnet';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'local';
  const v4 = ipv4(host);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    if (a === 127) return 'local';
    if (a === 100 && b >= 64 && b <= 127) return 'tailnet';
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'private';
    return 'anywhere';
  }
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1);
    if (v6 === '::1') return 'local';
    if (/^f[cd]/.test(v6) || /^fe[89ab]/.test(v6)) return 'private';
    return 'anywhere';
  }
  if (!host.includes('.') || /\.(local|internal|lan|home\.arpa)$/.test(host)) return 'private';
  return 'anywhere';
}

/** The same address for comparing (a suggestion already added): no trailing slash on the path, the host in lower case. */
export function sameLinkKey(value: string): string {
  const url = parseLinkUrl(value);
  if (!url) return value.trim();
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search}${url.hash}`;
}
