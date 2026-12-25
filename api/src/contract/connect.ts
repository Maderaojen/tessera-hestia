// The link `hestia connect` shows in its QR code: one code for both ways a
// phone can reach this computer.
//
//   both halves:  hestia://pair?url=<backend>&v=1&u=…&a=…&p=…&hk=…&ek=…&l=…&s=…&n=…&hp=…#code=<code>
//   URL only:     hestia://pair?url=<backend>#code=<code>      (pairing.ts's link, unchanged)
//   SSH only:     hestia://ssh-authorize?v=1&…                 (sshAuthorize.ts's link, unchanged)
//
// With both, it is a pairing link with the ssh-authorize fields added to its
// query: an app that only knows pairing links reads the URL half and ignores
// the rest (parsePairingLink reads `url` and `#code` only), so an older app
// still connects the way it always did. A newer one tries the URL first and
// falls back to SSH when the URL can't be reached.
//
// The SSH half carries secrets (ek, s): they go only in the app link, never
// in the web frontend's https link (connect's --link web is pairing.ts's
// webPairingLink, the URL half alone).
//
// The scan text (2026-11-17): what a QR code and
// a line to paste hold from now on, the app link's part after `://` behind
// a prefix that makes it no URL at all:
//
//   HESTIA/pair?url=…[&v=1&…]#code=…        HESTIA/ssh-authorize?v=1&…
//
// Every other app on a phone or a computer may register `hestia://` too,
// and the system hands such a link to whichever it picks: that app then
// holds the pairing code and the SSH secrets and can connect as the
// person. Text with no scheme (no `:` anywhere: the query and the code are
// percent-encoded) is not opened by a system camera, a terminal or a
// browser; only Hestia's own scanner and paste field read it. An app
// therefore never uses a connect link the system opened
// (CONNECT_LINK_FROM_OUTSIDE), and asks for the QR code to be scanned in
// the app instead. Both app links still read here: scanned or pasted in
// the app, an older host's link is as safe as the scan text.

import { APP_LINK_SCHEME, parsePairingLink } from './pairing.js';
import { parseSshAuthorizeLink, readSshAuthorizeQuery, writeSshAuthorizeQuery, type SshAuthorizeLink } from './sshAuthorize.js';

/** A combined link longer than this is not one the command wrote (the QR code wouldn't fit a terminal either). */
export const CONNECT_LINK_MAX_LENGTH = 2048;

export type ConnectLink = {
  /** The URL half: the backend and a one-use pairing code. */
  url: { backendUrl: string; code: string } | null;
  /** The SSH half: ssh-authorize's fields. */
  ssh: SshAuthorizeLink | null;
};

/** The app link for whichever halves there are (the table above); throws when there are none. */
export function connectAppLink(link: ConnectLink, scheme: string = APP_LINK_SCHEME): string {
  if (link.url) {
    const query = new URLSearchParams();
    query.set('url', link.url.backendUrl);
    if (link.ssh) writeSshAuthorizeQuery(link.ssh, query);
    return `${scheme}://pair?${query.toString()}#code=${encodeURIComponent(link.url.code)}`;
  }
  if (!link.ssh) throw new Error('a connect link needs a URL or SSH');
  const query = new URLSearchParams();
  writeSshAuthorizeQuery(link.ssh, query);
  return `${scheme}://ssh-authorize?${query.toString()}`;
}

/** The scan text's start: no scheme (`/`, not `:`), so nothing opens it as a link. */
export const CONNECT_SCAN_PREFIX = 'HESTIA/';

/**
 * Why an app didn't use a connect link: the system opened it (a link in the
 * app's scheme), so another app may have had it first. Fixed, for logs and
 * the scanner's sheet.
 */
export const CONNECT_LINK_FROM_OUTSIDE = 'connect_link_from_outside';

/** The QR code's and the line-to-paste's text for whichever halves there are; throws when there are none. */
export function connectScanText(link: ConnectLink): string {
  const appLink = connectAppLink(link, APP_LINK_SCHEME);
  return `${CONNECT_SCAN_PREFIX}${appLink.slice(`${APP_LINK_SCHEME}://`.length)}`;
}

// The scan text as the app link it was made from (null for other text).
function scanTextAsAppLink(text: string): string | null {
  if (text.slice(0, CONNECT_SCAN_PREFIX.length).toUpperCase() !== CONNECT_SCAN_PREFIX) return null;
  const rest = text.slice(CONNECT_SCAN_PREFIX.length);
  return /^(?:pair|ssh-authorize)\?/.test(rest) ? `${APP_LINK_SCHEME}://${rest}` : null;
}

/**
 * Any link a phone may be handed to connect: the scan text, the combined
 * link, a plain pairing link (app or web), or a plain ssh-authorize link; null for
 * anything else. An SSH half that is malformed or of a version this doesn't
 * know is dropped, and the URL half still used, rather than failing the
 * whole link.
 */
export function parseConnectLink(text: string): ConnectLink | null {
  const given = text.trim();
  if (given.length > CONNECT_LINK_MAX_LENGTH) return null;
  const trimmed = scanTextAsAppLink(given) ?? given;
  const pairing = parsePairingLink(trimmed);
  if (pairing) {
    let ssh: SshAuthorizeLink | null = null;
    // Only the app link carries an SSH half; the web link never does.
    if (pairing.kind === 'app' && new URL(trimmed).searchParams.has('v')) ssh = readSshAuthorizeQuery(new URL(trimmed).searchParams);
    return { url: { backendUrl: pairing.backendUrl, code: pairing.code }, ssh };
  }
  const ssh = parseSshAuthorizeLink(trimmed);
  return ssh ? { url: null, ssh } : null;
}
