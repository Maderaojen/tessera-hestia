import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import { z } from 'zod';
import { PREVIEW_CHANGE_MAX, PREVIEW_CHANGES_MAX, PREVIEW_MAX_DAYS, PREVIEW_REF_MAX, PREVIEW_SEEN_FILE, type PreviewRecord, type PreviewSeen, type PreviewSeenRecord } from '../../contract/appPreviews.js';

// The host's app previews: one folder each
// under the previews dir, written whole by `npm run preview:app`
// (web/scripts/preview-app.mjs) and renamed into place, so a folder whose
// name starts with "." is one still being written or replaced and isn't
// read. A record that doesn't read as the contract's PreviewRecord, or
// whose id isn't its folder's, is left out (and left alone: it may be a
// newer format's); one past its expiresAt is deleted with its folder, and
// so is one whose worktree is no longer there: its work is done with —
// merged (the ledger clears a ticket's worktree once its branch is merged)
// or given up — unless its worktree was only parked (ADR 0107: taken away
// for now to free a place while this very preview waits for the person;
// the ticket gets it back once the person answers), as the host says
// (`parked`, ModuleHost.tickets.parkedWorktrees). Deleting it here never takes it from an app showing it:
// the app keeps its own copy until it goes back to dev or the preview
// expires.
//
// Seen (2026-11-21): seen.json beside preview.json says the person looked
// at the build whose builtAt it names (POST /:id/seen). It goes with its
// folder: a new build of that id is renamed into place whole, so it isn't
// seen until it is said again; one naming another builtAt is ignored.
// Since 2026-12-05 (ADR 0099) the decision is the ticket's own 通過
// (passes.ts): seen.json is only written by POST /:id/seen, for apps from
// before, and still read, so a build said 沒問題 before keeps counting.

export const PREVIEW_ID = /^[a-z0-9-]{1,64}$/;
export const PREVIEW_FILES = ['mobile.zip', 'macos.zip'] as const;
export type PreviewFile = (typeof PREVIEW_FILES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = z.string().refine((text) => !Number.isNaN(Date.parse(text)));
const hex = z.string().regex(/^[0-9a-f]+$/);
const TICKET = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const recordSchema = z.object({
  format: z.literal(1),
  id: z.string().regex(PREVIEW_ID),
  label: z.string().min(1).max(200),
  branch: z.string().min(1).max(400),
  worktree: z.string().min(1).max(4096),
  commit: z.string().regex(/^[0-9a-f]{7,64}$/),
  dirty: z.boolean(),
  version: z.string().min(1).max(200),
  builtAt: iso,
  expiresAt: iso,
  ticket: TICKET.optional(),
  // ADR 0096, only added: every ticket on the worktree it was built in.
  tickets: z.array(TICKET).min(1).max(50).optional(),
  changedAt: iso.optional(),
  changes: z.array(z.string().max(PREVIEW_CHANGE_MAX)).max(PREVIEW_CHANGES_MAX).optional(),
  // ADR 0100, only added: its tickets' numbers, which build of its ticket.
  refs: z.array(z.string().min(1).max(PREVIEW_REF_MAX)).max(50).optional(),
  build: z.number().int().positive().optional(),
  mobile: z.object({
    file: z.literal('mobile.zip'),
    checksum: hex,
    sessionKey: z.string().min(1).max(2000),
    size: z.number().int().positive(),
    fingerprints: z.object({ ios: z.string().min(1).max(64), android: z.string().min(1).max(64) }),
  }).optional(),
  macos: z.object({
    file: z.literal('macos.zip'),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.number().int().positive(),
    fingerprint: z.string().min(1).max(64),
    signature: z.string().min(1).max(4000),
  }).optional(),
});

/** Whether a record may be shown at `now`: before its expiresAt, which is at most PREVIEW_MAX_DAYS after builtAt. */
export function previewLive(record: Pick<PreviewRecord, 'builtAt' | 'expiresAt'>, now: number): boolean {
  const built = Date.parse(record.builtAt);
  const expires = Date.parse(record.expiresAt);
  return expires > now && expires > built && expires - built <= PREVIEW_MAX_DAYS * DAY_MS;
}

const seenSchema = z.object({ format: z.literal(1), builtAt: iso, at: iso });

/** A preview as the store lists it: its record, and whether this build was seen. */
export type ListedRecord = PreviewRecord & { seen?: PreviewSeen };

/** Marking a build seen: done (when), a newer build is there now, or no such preview. */
/** `already` (ADR 0123): this build was marked seen before — nothing written, its first time answered. */
export type SeenOutcome = { ok: true; seen: PreviewSeen; record: PreviewRecord; already?: true } | { ok: false; why: 'replaced' | 'none' };

export type PreviewStore = {
  /** The previews that may be shown, newest first; expired ones and those whose worktree is gone are deleted on the way. */
  list(): Promise<ListedRecord[]>;
  /** Says the person looked at the build of `id` built at `builtAt`. */
  markSeen(id: string, builtAt: string): Promise<SeenOutcome>;
  /** The zip of a preview that may be shown, or null. */
  file(id: string, file: PreviewFile): Promise<{ path: string; size: number } | null>;
  /**
   * A folder moved or renamed (ADR 0102, through ModuleHost.paths.onRelocate):
   * each preview's worktree in it put where `map` says — before list()
   * finds the old one gone and deletes the preview. Only that field is
   * changed, the rest of the file kept as written; how many previews
   * change (`write` false only counts).
   */
  relocate(map: (p: string) => string | null, write: boolean): Promise<number>;
};

/** The worktree folders parked for now (ModuleHost.tickets.parkedWorktrees); absent: none. */
export type ParkedWorktrees = () => Promise<ReadonlySet<string>>;

export function previewStore(dir: string, now: () => number = Date.now, parked?: ParkedWorktrees): PreviewStore {
  async function read(id: string): Promise<PreviewRecord | 'expired' | 'done' | null> {
    let text: string;
    try {
      text = await readFile(path.join(dir, id, 'preview.json'), 'utf-8');
    } catch {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    const record = recordSchema.safeParse(parsed);
    if (!record.success || record.data.id !== id) return null;
    // A part whose zip isn't there as a plain file (not a link) of the size it says is left out.
    const data: PreviewRecord = { ...record.data };
    for (const name of ['mobile', 'macos'] as const) {
      const part = data[name];
      if (!part) continue;
      const size = await lstat(path.join(dir, id, part.file)).then((info) => (info.isFile() ? info.size : -1), () => -1);
      if (size !== part.size) delete data[name];
    }
    if (!previewLive(data, now())) return 'expired';
    // Only a worktree known to be gone; one that can't be looked at stays.
    const gone = await lstat(data.worktree).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
    if (!gone) return data;
    // Parked, not done with: kept for the person's look. Parked ones that can't be read now: kept, and said
    // (ADR 0123 E) — taken for done, a parked preview would be deleted for a passing failure.
    const kept = parked ? await parked().catch((error: unknown) => {
      console.error(`[app-previews] app_previews_parked_unreadable: kept ${id} (its worktree ${data.worktree} is gone) until the parked worktrees can be read`, error);
      return null;
    }) : new Set<string>();
    return !kept || kept.has(data.worktree) ? data : 'done';
  }

  async function seenOf(record: PreviewRecord): Promise<PreviewSeen | null> {
    try {
      const parsed = seenSchema.safeParse(JSON.parse(await readFile(path.join(dir, record.id, PREVIEW_SEEN_FILE), 'utf-8')));
      return parsed.success && parsed.data.builtAt === record.builtAt ? { at: parsed.data.at } : null;
    } catch {
      return null;
    }
  }

  return {
    async markSeen(id, builtAt) {
      if (!PREVIEW_ID.test(id)) return { ok: false, why: 'none' };
      const record = await read(id);
      if (!record || record === 'expired' || record === 'done') return { ok: false, why: 'none' };
      if (record.builtAt !== builtAt) return { ok: false, why: 'replaced' };
      // Seen already, this very build (沒問題 pressed twice): made already.
      const before = await seenOf(record);
      if (before) return { ok: true, seen: before, record, already: true };
      const seen: PreviewSeenRecord = { format: 1, builtAt, at: new Date(now()).toISOString() };
      // Written whole, then renamed: the tap runner never reads half of it.
      await writeFileAtomic(path.join(dir, id, PREVIEW_SEEN_FILE), `${JSON.stringify(seen)}\n`);
      return { ok: true, seen: { at: seen.at }, record };
    },
    async list() {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const records: ListedRecord[] = [];
      for (const id of names.filter((name) => PREVIEW_ID.test(name))) {
        const record = await read(id);
        if (record === 'expired' || record === 'done') {
          await rm(path.join(dir, id), { recursive: true, force: true }).catch((error: unknown) => console.error(`[app-previews] could not delete the ${record} ${id}`, error));
          continue;
        }
        if (!record || !(record.mobile || record.macos)) continue;
        const seen = await seenOf(record);
        records.push(seen ? { ...record, seen } : record);
      }
      return records.sort((a, b) => Date.parse(b.builtAt) - Date.parse(a.builtAt));
    },
    async relocate(map, write) {
      const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [] as string[];
        throw error;
      });
      let count = 0;
      for (const id of names.filter((name) => PREVIEW_ID.test(name))) {
        const file = path.join(dir, id, 'preview.json');
        let raw: Record<string, unknown>;
        try {
          raw = JSON.parse(await readFile(file, 'utf-8')) as Record<string, unknown>;
        } catch {
          continue;
        }
        const moved = typeof raw.worktree === 'string' ? map(raw.worktree) : null;
        if (moved === null) continue;
        count += 1;
        if (!write) continue;
        // Written whole, then renamed, as preview-app.mjs and markSeen do.
        await writeFileAtomic(file, `${JSON.stringify({ ...raw, worktree: moved }, null, 2)}\n`);
      }
      return count;
    },
    async file(id, file) {
      if (!PREVIEW_ID.test(id) || !PREVIEW_FILES.includes(file)) return null;
      const record = await read(id);
      if (!record || record === 'expired' || record === 'done') return null;
      const part = file === 'mobile.zip' ? record.mobile : record.macos;
      return part ? { path: path.join(dir, id, part.file), size: part.size } : null;
    },
  };
}
