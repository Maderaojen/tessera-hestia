// Every link a Hestia app reads from a QR code, a paste or the system, read
// in one place:
// a client hands whatever text it got to parseHestiaLink and gets back what
// it is, as one of a closed set of kinds, or null for text that isn't
// Hestia's at all. Each kind's own format stays where it is defined (and
// accepted exactly as before, older formats included):
//
//   connect  hestia://pair?…#code=…, https://…/login?mode=add&url=…#pair=…,
//            hestia://ssh-authorize?v=1&…                  (connect.ts)
//   approve  hestia://approve?url=…&r=…                     (deviceApproval.ts)
//   approveSetup  hestia://approve?url=…  (approving is off there: turn it on)
//   receive  hestia://receive?v=1&h=…&p=…&i=…&k=…[&n=…]     (connectPush.ts)
//
// (and the same with Hestia Dev's scheme, hestia-dev://).
//
// Versioned: APP_LINKS_VERSION counts the kinds this contract knows. A
// link in an app's scheme whose kind (the part after `://`) this version
// doesn't know, or a known kind that didn't read (a newer `v`, say), comes
// back as `unsupported` rather than null: the app can then say "update
// Hestia" instead of "not a Hestia QR code". Apps, the web and backends
// update separately, so a newer one may hand an older one such a link.

import { APP_LINK_SCHEMES } from './pairing.js';
import { CONNECT_LINK_MAX_LENGTH, parseConnectLink, type ConnectLink } from './connect.js';
import { parseApprovalLink, parseApprovalSetupLink, type ApprovalLink, type ApprovalSetupLink } from './deviceApproval.js';
import { parseReceiveLink, type ReceiveLink } from './connectPush.js';

/** 1: connect, approve, approveSetup, receive. Bump when a kind is added. */
export const APP_LINKS_VERSION = 1;

export const APP_LINK_KINDS = ['connect', 'approve', 'approveSetup', 'receive'] as const;
export type HestiaLinkKind = (typeof APP_LINK_KINDS)[number];

/** The names after `scheme://` that each kind is written with. */
const KIND_OF_NAME: Record<string, HestiaLinkKind> = {
  pair: 'connect',
  'ssh-authorize': 'connect',
  approve: 'approve',
  receive: 'receive',
};

export type HestiaLink =
  /** Adding a host: `hestia connect`'s, `hestia pair`'s or `hestia ssh-authorize`'s link. */
  | { kind: 'connect'; link: ConnectLink }
  /** Another device asking a host for a sign-in, for a signed-in device to allow. */
  | { kind: 'approve'; link: ApprovalLink }
  /** A device that would ask for a sign-in, but approving is off on the host: for a signed-in device to turn it on. */
  | { kind: 'approveSetup'; link: ApprovalSetupLink }
  /** Another device waiting to be sent a host's connection. */
  | { kind: 'receive'; link: ReceiveLink }
  /** An app link of a kind (or a version of one) this contract doesn't read. `name` is what followed `://`. */
  | { kind: 'unsupported'; name: string };

/** What `text` is: one of the kinds above, or null for anything that isn't a Hestia link. */
export function parseHestiaLink(text: string): HestiaLink | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > CONNECT_LINK_MAX_LENGTH) return null;
  const connect = parseConnectLink(trimmed);
  if (connect) return { kind: 'connect', link: connect };
  const approve = parseApprovalLink(trimmed);
  if (approve) return { kind: 'approve', link: approve };
  const setup = parseApprovalSetupLink(trimmed);
  if (setup) return { kind: 'approveSetup', link: setup };
  const receive = parseReceiveLink(trimmed);
  if (receive) return { kind: 'receive', link: receive };
  const name = appLinkName(trimmed);
  return name === null ? null : { kind: 'unsupported', name };
}

/** The kind a link's name says it is, whether or not it read; null for a name no kind uses. */
export function hestiaLinkKindOfName(name: string): HestiaLinkKind | null {
  return KIND_OF_NAME[name] ?? null;
}

// `hestia://<name>?…` (or `hestia:<name>?…`): the name; null when the text
// isn't in an app's scheme at all.
function appLinkName(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const scheme = url.protocol.replace(/:$/, '');
  if (!APP_LINK_SCHEMES.includes(scheme)) return null;
  const name = (url.hostname || url.pathname.replace(/^\/+/, '').split('/')[0] || '').toLowerCase();
  return /^[a-z0-9-]{1,32}$/.test(name) ? name : null;
}
