import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import {
  FOLDER_MOVE_VERSION, relocatePath,
  type FolderRelocationMode, type FolderMoveOwnerPlan, type FolderMoveOwnerResult, type FolderMoveResult,
} from '../contract/folderMove.js';

// 改路徑 (ADR 0102): every place that keeps
// an absolute path registers an owner here — the core's stores beside
// their own data (wiring.ts lists them), a module through
// ModuleHost.paths.onRelocate, a CLI's conversations through its runtime
// (capability relocate_conversations). A move hands each owner one pure
// map (old path → new path, null outside the moved folder) and never
// knows any owner's format: a new place that keeps paths only registers.
//
// plan counts what an owner would change and writes nothing; apply
// changes it and counts. Owners don't depend on each other: one failing
// leaves the others done, and nothing is rolled back (ADR 0102 §7). A run
// is journalled in the state folder (folder-moves/<id>.json: from, to,
// mode, each owner's status, written after every step), so a retry runs
// only the owners that failed. Renaming the folder itself is the caller's
// (the folder-move module), before run().
//
// Removing it: nothing calls it without the folder-move module; the
// owners' plan/apply stay harmless. To take it out with them, delete this
// folder, the owners' registration (wiring.ts, main.ts) and
// ModuleHost.paths.onRelocate / relocation.

/** Where `p` goes in this move, null when it isn't in the moved folder (contract relocatePath). */
export type PathMap = (p: string) => string | null;

/**
 * A reroot's scope (docs/plans/project-roots.md B4): the project, its
 * sessions whose cwd was the old root (chosen before the run, so a retry
 * changes the same ones), and their CLI conversations by runtime.
 */
export type RerootScope = { projectId: string; sessionIds: string[]; conversations: { runtimeId: string; id: string }[] };

/**
 * The folders of this move: for an owner that has to look at the folder
 * itself (git's worktrees). A reroot moves no folder: `from` is the old
 * root, `to` the new one, `reroot` what changes.
 */
export type PathMove = { mode: FolderRelocationMode; from: string; to: string; reroot?: RerootScope };

/** The modes an owner takes part in unless it says otherwise: a reroot only runs the owners that name it. */
const DEFAULT_MODES: readonly FolderRelocationMode[] = ['move', 'relink'];

/** One owner of remembered paths. Each returns how many of its records the move changes. */
export type PathOwner = {
  id: string;
  /** The modes it runs in (DEFAULT_MODES when absent: a module's owner never sees a reroot). */
  modes?: readonly FolderRelocationMode[];
  plan(map: PathMap, move: PathMove): Promise<number>;
  apply(map: PathMap, move: PathMove): Promise<number>;
};

/** An owner with one function for both: `write` false counts only. */
export function pathOwner(id: string, relocate: (map: PathMap, write: boolean, move: PathMove) => Promise<number>, modes?: readonly FolderRelocationMode[]): PathOwner {
  return { id, ...(modes ? { modes } : {}), plan: (map, move) => relocate(map, false, move), apply: (map, move) => relocate(map, true, move) };
}

const takesPart = (owner: PathOwner, mode: FolderRelocationMode) => (owner.modes ?? DEFAULT_MODES).includes(mode);

/** An owner's failure: a fixed code for the journal and the app (an Error whose `code` is one, else owner_failed). */
export function failureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'owner_failed';
}

/** An error an owner throws with its own code. */
export class RelocationError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

type Journal = {
  version: 1;
  id: string;
  mode: FolderRelocationMode;
  from: string;
  to: string;
  reroot?: RerootScope;
  folder: FolderMoveResult['folder'];
  owners: FolderMoveOwnerResult[];
  at: string;
};

const JOURNAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Relocation = {
  register(owner: PathOwner): () => void;
  /** The registered owners' ids, in the order they run. */
  ownerIds(): string[];
  /** What each owner would change (those with none left out); nothing written. */
  plan(move: PathMove): Promise<FolderMoveOwnerPlan[]>;
  /**
   * Applies every owner, journalled. `before` (a move's rename) runs first,
   * inside the same turn; when it throws nothing is journalled and the
   * error is the caller's. Without it the folder is already where `to` says.
   */
  run(move: PathMove, before?: () => Promise<void>): Promise<FolderMoveResult>;
  /**
   * Whether `p` is in a folder on the move: from just before its rename
   * until every owner has its new path (failed owners keep it on the move
   * until a retry gets them done, for as long as this process runs). A
   * module's own sweep that finds a folder missing waits while this is
   * true instead of taking it as gone.
   */
  moving(p: string): boolean;
  /** Runs the failed owners of a journalled run again; null when there is no such run. */
  retry(id: string): Promise<FolderMoveResult | null>;
};

export type RelocationDeps = { dir: string; now?: () => Date; newId?: () => string; log?: (line: string, error?: unknown) => void };

export function createRelocation(deps: RelocationDeps): Relocation {
  const owners: PathOwner[] = [];
  const now = () => (deps.now?.() ?? new Date()).toISOString();
  const log = deps.log ?? ((line, error) => console.error(line, error ?? ''));
  // One move at a time: two at once could each map the other's half-written paths.
  let queue: Promise<unknown> = Promise.resolve();
  const serially = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  const journalFile = (id: string) => path.join(deps.dir, `${id}.json`);
  async function save(journal: Journal): Promise<void> {
    await mkdir(deps.dir, { recursive: true });
    await writeFileAtomic(journalFile(journal.id), `${JSON.stringify(journal, null, 2)}\n`);
  }
  async function load(id: string): Promise<Journal | null> {
    if (!JOURNAL_ID.test(id)) return null;
    try {
      const raw = JSON.parse(await readFile(journalFile(id), 'utf8')) as Journal;
      return raw?.version === 1 && raw.id === id && Array.isArray(raw.owners) ? raw : null;
    } catch {
      return null;
    }
  }

  // The moves not settled yet, by journal id (or a placeholder while renaming).
  const unsettled = new Map<string, PathMove>();
  const settle = (result: FolderMoveResult, move: PathMove) => {
    if (result.complete) unsettled.delete(result.id);
    else unsettled.set(result.id, move);
    return result;
  };

  // A reroot moves no folder: no path is mapped (its owners read `move.reroot`).
  const mapOf = (move: PathMove): PathMap => (move.mode === 'reroot' ? () => null : (p) => relocatePath(p, move.from, move.to));
  const moveOf = (journal: Journal): PathMove => ({ mode: journal.mode, from: journal.from, to: journal.to, ...(journal.reroot ? { reroot: journal.reroot } : {}) });

  /** Applies the journal's owners that aren't done, one after another, saving after each. */
  async function applyPending(journal: Journal): Promise<FolderMoveResult> {
    const move = moveOf(journal);
    const map = mapOf(move);
    for (const entry of journal.owners) {
      if (entry.status === 'done') continue;
      const owner = owners.find((candidate) => candidate.id === entry.id);
      if (!owner) {
        // Its module was taken out since: nothing of it is left to change.
        Object.assign(entry, { status: 'failed', count: 0, error: 'owner_gone' });
      } else {
        try {
          const count = await owner.apply(map, move);
          entry.status = 'done';
          entry.count = count;
          delete entry.error;
        } catch (error) {
          const code = failureCode(error);
          Object.assign(entry, { status: 'failed', error: code });
          log(`[relocation] ${journal.id} owner ${entry.id} failed: ${code}`, error);
        }
      }
      await save(journal);
    }
    return resultOf(journal);
  }

  return {
    register(owner) {
      if (owners.some((known) => known.id === owner.id)) throw new Error(`path owner ${owner.id} is already registered`);
      owners.push(owner);
      return () => {
        const at = owners.indexOf(owner);
        if (at >= 0) owners.splice(at, 1);
      };
    },
    ownerIds: () => owners.map((owner) => owner.id),
    async plan(move) {
      const map = mapOf(move);
      const planned: FolderMoveOwnerPlan[] = [];
      for (const owner of owners.filter((candidate) => takesPart(candidate, move.mode))) {
        // A plan that can't count is left out, not a refusal: apply says what went wrong.
        const count = await owner.plan(map, move).catch((error: unknown) => { log(`[relocation] plan of ${owner.id} failed`, error); return 0; });
        if (count > 0) planned.push({ id: owner.id, count });
      }
      return planned;
    },
    moving: (p) => [...unsettled.values()].some((move) => move.mode !== 'reroot' && relocatePath(p, move.from, move.to) !== null),
    run(move, before) {
      return serially(async () => {
        const renaming = `renaming:${randomUUID()}`;
        unsettled.set(renaming, move);
        try {
          await before?.();
        } catch (error) {
          unsettled.delete(renaming);
          throw error;
        }
        const journal: Journal = {
          version: 1, id: (deps.newId ?? randomUUID)(), mode: move.mode, from: move.from, to: move.to,
          ...(move.reroot ? { reroot: move.reroot } : {}),
          folder: move.mode === 'move' ? 'moved' : 'linked',
          owners: owners.filter((owner) => takesPart(owner, move.mode)).map((owner) => ({ id: owner.id, status: 'pending', count: 0 })),
          at: now(),
        };
        try {
          await save(journal);
          return settle(await applyPending(journal), move);
        } finally {
          unsettled.delete(renaming);
        }
      });
    },
    retry(id) {
      return serially(async () => {
        const journal = await load(id);
        if (!journal) return null;
        for (const entry of journal.owners) if (entry.status === 'failed') entry.status = 'pending';
        return settle(await applyPending(journal), moveOf(journal));
      });
    },
  };
}

/** The answer of a run: owners that changed something or failed (none-to-change left out). */
function resultOf(journal: Journal): FolderMoveResult {
  return {
    version: FOLDER_MOVE_VERSION,
    id: journal.id,
    mode: journal.mode,
    from: journal.from,
    to: journal.to,
    folder: journal.folder,
    owners: journal.owners.filter((entry) => entry.status !== 'done' || entry.count > 0).map((entry) => ({ ...entry })),
    complete: journal.owners.every((entry) => entry.status === 'done'),
    at: journal.at,
  };
}
