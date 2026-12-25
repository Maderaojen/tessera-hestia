// App previews: a worktree's web files, built
// and signed on the host, that Hestia Dev (iPhone, Android, Mac) can switch
// to without a merge or a deploy — the user's 「不用合併、部署就能看」.
// A built-in module, api/src/extensions/app-previews/, routes under
// /api/app-previews; GET /meta lists APP_PREVIEWS_CAPABILITY while it is
// there. Only Hestia Dev takes them: a preview is signed with the dev
// channel's live-update key, which the production app doesn't trust.
//
// Made by `npm run preview:app` in a worktree's web/ (web/scripts/preview-app.mjs):
// it builds the mobile (vite --mode native) and Mac (--mode desktop)
// web files with the preview's stamp, signs them as the live update does
// (§6, §8) and writes
// <previews dir>/<id>/preview.json (PreviewRecord) beside mobile.zip and
// macos.zip. The previews dir is the dev backend's <stateDir>/previews
// (~/.config/madera/hestia-dev/previews), or $HESTIA_PREVIEWS_DIR. One
// preview per worktree: a new build replaces the last one of that id.
//
// Inside each signed zip, hestia-web-version.json is
// {"version": "<package>-<count>-<7 hex>", "preview": PreviewStamp}. The
// native 「不降版」 floor (iOS LiveUpdateFloor.swift, Android
// LiveUpdateFloor.java, Mac live_update/core.rs) shows a bundle that carries
// a `preview` whose `expiresAt` hasn't passed (and is at most
// PREVIEW_MAX_DAYS after `builtAt`) whatever its commit count, and never
// raises the floor for it: going back to dev takes the latest dev bundle as
// before.
//
// Versioned: APP_PREVIEWS_VERSION is the list's format, PreviewRecord's
// `format` the record's. Fields are only added within a version; an app
// (and a host) reads a field it doesn't know as absent. 2026-11-21 (ADR
// 0096), only added: `tickets` — a preview belongs to every ticket on the
// worktree it was built in (a group done together); `ticket` stays its
// first, so an older host or app reads it as that ticket's.
// 2026-11-21, only added: `seen` — the person looked at this build and
// said so (the ticket's 「沒問題，開始測試」, until 2026-11-22 「看過了」; POST /:id/seen), kept as
// <previews dir>/<id>/seen.json beside preview.json; a new build replaces
// the folder, so it is seen again. The tap runner reads that file to let an
// agent's taps run (scripts/lib/tap-gates.mjs previewSeen).
// 2026-12-05 (ADR 0099, 一個通過): the decision is the ticket's own 通過
// (the ledger's accepted), no longer a file of the preview's. `seen` keeps
// its shape and now says decided: one of its tickets is passed (its
// `at` the pass, ModuleHost.tickets.about's `passedAt`), or — written
// before, or by an app from before through POST /:id/seen — seen.json
// names this build. seen.json is only read for that; nothing new writes it
// but that older route.
// 2026-12-06 (ADR 0100), only added: `refs` — its tickets' numbers
// (`Q-T128`), in `tickets`' order — and `build`, which build of its ticket
// this is (1, 2, 3…): the app names a preview 「Q-T128 · 第 3 版」, a
// group's 「Q-T128 ＋ Q-T131」; the web version stays in the details.
// 2026-12-16 (工單 Q-T1417), only added: `commits` — the commits the build
// has (its head and the branch's commits not on main), so the ledger can
// tell whether a ticket's 做了 is in it: a group's
// preview belongs to every ticket on its worktree, not every one of them
// has its work in it yet.
import type { ProjectWorkflow } from './workflow.js';


export const APP_PREVIEWS_MODULE_ID = 'app-previews';
export const APP_PREVIEWS_CAPABILITY = 'app_previews';
export type AppPreviewsCapability = typeof APP_PREVIEWS_CAPABILITY;
export const APP_PREVIEWS_VERSION = 1;

/** How long a preview may be shown after it was built (days). */
export const PREVIEW_MAX_DAYS = 7;

/** A download link's lifetime: the app fetches it right after listing. */
export const PREVIEW_LINK_TTL_MS = 10 * 60 * 1000;

/** What the signed zip's hestia-web-version.json carries as `preview`. */
export type PreviewStamp = {
  /** [a-z0-9-]{1,64}: the worktree's branch, slugged. */
  id: string;
  /** What the app shows: the ticket's title (a group's every title, web/scripts/preview-bundle.mjs groupLabel), or the branch. */
  label: string;
  /** ISO 8601. */
  builtAt: string;
  /** ISO 8601, at most PREVIEW_MAX_DAYS after builtAt. */
  expiresAt: string;
}

/** At most this many of a preview's `changes`, each at most PREVIEW_CHANGE_MAX characters. */
export const PREVIEW_CHANGES_MAX = 20;
export const PREVIEW_CHANGE_MAX = 200;

/**
 * What the app knows of the preview it is running (__HESTIA_PREVIEW__):
 * the stamp, and — not signed, not in hestia-web-version.json, only for
 * the words on the screen — its ticket (and a group's every ticket, `tickets`, 2026-11-22), what this round changed and
 * whether it had uncommitted changes, and when it last changed (the build's notes, web/vite.config.ts).
 * A preview built before these existed has the stamp alone.
 */
export type RunningPreview = PreviewStamp & { ticket?: string; tickets?: string[]; changes?: string[]; dirty?: boolean; changedAt?: string; refs?: string[]; build?: number };

/** At most this many characters in one of a preview's `refs`. */
export const PREVIEW_REF_MAX = 40;

/** The mobile (iOS and Android, one @capgo/capacitor-updater bundle) part. */
export type PreviewMobile = {
  file: 'mobile.zip';
  /** The updater's own fields (native-bundle.mjs signBundle). */
  checksum: string;
  sessionKey: string;
  size: number;
  /** Native fingerprints the web files were built against (native-bundle.mjs nativeFingerprints). */
  fingerprints: { ios: string; android: string };
}

/** The Mac part: the Mac live update's format (native-live-update.md §8). */
export type PreviewMacos = {
  file: 'macos.zip';
  /** SHA-256 of the zip, hex. */
  sha256: string;
  size: number;
  /** The Mac native fingerprint (macos-bundle.mjs). */
  fingerprint: string;
  /**
   * RSASSA-PKCS1-v1_5 SHA-256 with the dev key, base64, over the lines
   * `hestia-macos-preview 1`, `fingerprint <f>`, `version <v>`,
   * `sha256 <hex>`, `preview <id>`, `expires <expiresAt>` (joined by "\n",
   * no newline after the last; web/scripts/preview-bundle.mjs
   * macosPreviewStatement).
   */
  signature: string;
}

/** <previews dir>/<id>/preview.json, written by preview-app.mjs. */
export type PreviewRecord = {
  format: 1;
  id: string;
  label: string;
  branch: string;
  worktree: string;
  commit: string;
  /** Built with uncommitted changes in it. */
  dirty: boolean;
  /** The web version inside the zips (formatWebVersion). */
  version: string;
  builtAt: string;
  expiresAt: string;
  /**
   * The ledger ticket whose worktree it was built in (`hestia ledger
   * worktrees --json`); absent when the worktree is no ticket's, or the
   * ledger didn't answer. The app also matches a ticket by `branch`.
   */
  ticket?: string;
  /**
   * Every ticket on that worktree (2026-11-21, ADR 0096, only added): the
   * one it was made for first (`ticket`), then those put on it with
   * `--join`. Absent: `ticket` alone (a record from before, or no group).
   */
  tickets?: string[];
  /**
   * What this round changed: the subjects of the branch's commits not on
   * origin/main, newest first (PREVIEW_CHANGES_MAX, PREVIEW_CHANGE_MAX);
   * `dirty` says whether there was more, uncommitted.
   */
  changes?: string[];
  /** ISO 8601: when this round last changed — the newest of those commits, or the build when there was more uncommitted. */
  changedAt?: string;
  /** Its tickets' numbers, in `tickets`' order (2026-12-06, ADR 0100, only added); absent: none known when it was built. */
  refs?: string[];
  /** Which build of its ticket this is, from 1 (2026-12-06, ADR 0100, only added); absent: a record from before. */
  build?: number;
  /**
   * The commits it was built from (2026-12-16, 工單 Q-T1417, only added):
   * `commit` and the branch's commits not on origin/main, full SHAs, newest
   * first, at most PREVIEW_COMMITS_MAX. Absent: a record from before — not known.
   */
  commits?: string[];
  mobile?: PreviewMobile;
  macos?: PreviewMacos;
}

/** At most this many of a preview's `commits`. */
export const PREVIEW_COMMITS_MAX = 200;

/** GET /api/app-previews: the host's previews that haven't expired, newest first. */
export type AppPreviewsReport = {
  version: typeof APP_PREVIEWS_VERSION;
  previews: AppPreview[];
}

export type AppPreview = {
  id: string;
  label: string;
  branch: string;
  commit: string;
  dirty: boolean;
  version: string;
  builtAt: string;
  expiresAt: string;
  /** As PreviewRecord's. */
  ticket?: string;
  /** As PreviewRecord's (ADR 0096, only added): every ticket it is of. */
  tickets?: string[];
  /**
   * The project `ticket` is in (the ledger's list id), looked up as the
   * list is made (2026-11-20, only added). Absent when there is no ticket,
   * the host has no ledger or doesn't know the ticket, or the host is
   * older: the app groups such a preview under 其他.
   */
  project?: string;
  changes?: string[];
  changedAt?: string;
  /**
   * Its tickets' numbers (2026-12-06, ADR 0100, only added): the record's,
   * else the ledger's (ModuleHost.tickets.about) for a record from before.
   * Absent: none known, or a host from before — the app names it by `label`.
   */
  refs?: string[];
  /** As PreviewRecord's. */
  build?: number;
  /**
   * Each part with `path`, the link to its zip on this host (relative to
   * the host's address the app reached, e.g. `/api/app-previews/<id>/mobile.zip?link=…`)
   * that works without a login for PREVIEW_LINK_TTL_MS: the updater
   * downloads natively, without the app's token.
   */
  mobile?: PreviewMobile & { path: string };
  macos?: PreviewMacos & { path: string };
  /**
   * Decided (2026-11-21, only added): one of its tickets is passed (ADR
   * 0099, 2026-12-05), or the person said they looked at this very build
   * the older way (seen.json); absent: not yet, or a host from before.
   */
  seen?: PreviewSeen;
  /**
   * What pressing its button leads to, by the repo's workflow (2026-11-22,
   * only added; docs/plans/project-workflow.md): `tests` (沒問題，開始測試,
   * the AI runs the tests it declares on a confirm, then lands), `land`
   * (沒問題，送出: no tests on a confirm, the AI lands), `look` (看過了:
   * neither declared, only marked seen). Absent: a host from before, as `tests`.
   */
  afterSeen?: PreviewAfterSeen;
}

export const PREVIEW_AFTER_SEEN = ['tests', 'land', 'look'] as const;
export type PreviewAfterSeen = (typeof PREVIEW_AFTER_SEEN)[number];

/** What a look at a preview leads to, by the workflow (the user, 2026-11-22: 「照建議」): its tests, else landing, else only the look. */
export function afterSeenOf(workflow: Pick<ProjectWorkflow, 'preview' | 'confirm' | 'land'>): PreviewAfterSeen {
  if (!workflow.preview) return 'look';
  if (workflow.confirm) return 'tests';
  return workflow.land ? 'land' : 'look';
}

/** When it was decided: the ticket passed, or (older) the person said they looked at that build (ISO 8601). */
export type PreviewSeen = { at: string };

/** The file beside preview.json that says so; the tap runner reads it too (scripts/fixtures/tap-targets/gate.mjs). */
export const PREVIEW_SEEN_FILE = 'seen.json';

/** <previews dir>/<id>/seen.json: the build seen (its `builtAt`) and when. */
export type PreviewSeenRecord = { format: 1; builtAt: string; at: string };

/**
 * POST /api/app-previews/:id/seen — kept for apps from before ADR 0099
 * (2026-12-05), whose 「沒問題，開始測試」 calls it; an app since passes the
 * ticket (the ledger's accepted), which is the decision and sends it.
 * Only the user's own login: the build
 * the person looked at (its `builtAt`, as listed). 200 { seen }; 409
 * preview_replaced when a newer build is there now (look at that one);
 * 404 not_found when there is no such preview.
 */
export type PreviewSeenRequest = { builtAt: string };
/** `already` (ADR 0123, only added): this build was seen before — its first time, nobody told again. */
export type PreviewSeenResponse = { seen: PreviewSeen; already?: true };

/**
 * Every ticket a preview is of (2026-11-22, ADR 0096 「一組沒有主從」): its
 * `tickets` (a group's worktree, each one alike), else its one `ticket`;
 * none without either. Wherever a preview counts for its tickets (waiting
 * on a look, 沒問題 told, the ticket's flags), it counts for all of these,
 * never only the first.
 */
export function previewTicketIds(preview: Pick<AppPreview, 'ticket' | 'tickets'>): string[] {
  if (preview.tickets?.length) return [...new Set(preview.tickets)];
  return preview.ticket ? [preview.ticket] : [];
}

/** A ticket's look at a preview (previewTicketLooks): when that build was made and, when known, the commits it has. */
export type PreviewTicketLook = { id: string; since: string; commits?: string[] };

/**
 * The tickets whose preview waits for the person's look (2026-11-22): every ticket of each preview
 * (previewTicketIds — a group's each one, none of them second) whose newest
 * build isn't `seen`, with that build's `builtAt` (a ticket in two such
 * previews: the newer). The host answers ModuleHost.tickets.lookFacts with it:
 * the ledger counts such a ticket in work as waiting on you, but not one
 * built before the ticket was last sent back (2026-12-05); the app's ticket
 * flag says the same
 * (features/app-previews/install.ts, `look`).
 */
export function previewTicketLooks(previews: readonly (Pick<AppPreview, 'ticket' | 'tickets' | 'seen' | 'builtAt'> & { commits?: readonly string[] })[]): PreviewTicketLook[] {
  const found = new Map<string, PreviewTicketLook>();
  for (const preview of previews) {
    if (preview.seen) continue;
    for (const id of previewTicketIds(preview)) {
      const before = found.get(id);
      if (before && Date.parse(preview.builtAt) <= Date.parse(before.since)) continue;
      // The commits it has (2026-12-16, Q-T1417): what the ledger tells a ticket's 做了 in it by.
      found.set(id, { id, since: preview.builtAt, ...(preview.commits ? { commits: [...preview.commits] } : {}) });
    }
  }
  return [...found.values()];
}

/** The updater's name for a preview bundle (never a web version, so the update server always offers dev's latest over it). */
export function previewBundleName(stamp: Pick<PreviewStamp, 'id' | 'builtAt'>): string {
  return `preview-${stamp.id}-${stamp.builtAt.replace(/[^0-9]/g, '').slice(0, 14)}`;
}

/**
 * The app's address of its 預覽版本 page opened at preview `id`: where the
 * host's push when a preview is built takes the person
 * (api/src/extensions/app-previews/ready.ts; the app's
 * features/app-previews/overlayPage.ts).
 */
export function appPreviewAddress(id: string): string {
  return `/app-previews/${id}`;
}

/**
 * One build of one preview, the one rule for whether a preview is new (the
 * host's push, api/src/extensions/app-previews/ready.ts; the app's notice,
 * features/app-previews/previewReady.ts): a preview rebuilt is new again.
 */
export function previewBuildKey(preview: { id: string; builtAt: string }): string {
  return `${preview.id}@${preview.builtAt}`;
}

/**
 * The previews in `listed` whose build (`keyOf`: previewBuildKey, or it
 * with more around it, as the app's per host) isn't in `known`. `known`
 * null — the first read: none, so what was there before is only
 * remembered, never told as new.
 */
export function freshBuilds<T>(known: ReadonlySet<string> | null, listed: readonly T[], keyOf: (preview: T) => string): T[] {
  return known ? listed.filter((preview) => !known.has(keyOf(preview))) : [];
}

/** A ticket as a preview is matched to it: its id, and its open worktree's branch (null: none). */
export type PreviewTicket = { id: string; branch: string | null };

/**
 * Whether `preview` is of `ticket`, the one rule (the app's 可以預覽 list,
 * its ticket's ▶ and its strip's 預覽, its notice; docs/specs/app-previews.md
 * §3): a ticket it names — any of `tickets` (every ticket on a group's
 * worktree, ADR 0096), else its one `ticket`; one that names none (built
 * while the host's ledger didn't answer) by the ticket's branch. A ticket
 * put on the worktree after the preview was built is in the next build's
 * `tickets`.
 */
export function previewIsOfTicket(preview: Pick<AppPreview, 'ticket' | 'tickets' | 'branch'>, ticket: PreviewTicket): boolean {
  const named = preview.tickets?.length ? preview.tickets : preview.ticket ? [preview.ticket] : [];
  return named.length ? named.includes(ticket.id) : !!ticket.branch && preview.branch === ticket.branch;
}

/**
 * Each ticket's preview among `listed` (`previewOf` reads an entry's
 * preview, as the app's are per host): of the ticket's previews
 * (previewIsOfTicket), the newest build — an older one is an older version
 * of the same thing; the same moment: the first listed. In `listed`'s
 * order, each with its ticket; a ticket with none has no entry.
 */
export function ticketsPreviews<T>(
  listed: readonly T[],
  tickets: readonly PreviewTicket[],
  previewOf: (entry: T) => Pick<AppPreview, 'ticket' | 'tickets' | 'branch' | 'builtAt'>,
): { ticketId: string; entry: T }[] {
  const newest = new Map<T, string>();
  for (const ticket of tickets) {
    let found: T | null = null;
    for (const entry of listed) {
      if (!previewIsOfTicket(previewOf(entry), ticket)) continue;
      if (found === null || Date.parse(previewOf(entry).builtAt) > Date.parse(previewOf(found).builtAt)) found = entry;
    }
    if (found !== null && !newest.has(found)) newest.set(found, ticket.id);
  }
  return listed.flatMap((entry) => {
    const ticketId = newest.get(entry);
    return ticketId === undefined ? [] : [{ ticketId, entry }];
  });
}
