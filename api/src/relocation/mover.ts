import { rename } from 'node:fs/promises';
import type { FolderMoveError, FolderMoveOutcome, FolderMoveOwnerPlan, FolderMoveRefusal, FolderMoveRequest, FolderMoveResult } from '../contract/folderMove.js';
import { t, type MessageKey } from '../i18n/index.js';
import { checkMove, type FolderMoveChecks } from './checks.js';
import type { Relocation } from './index.js';

// Moving or relinking a folder as a whole:
// the checks (checks.ts), then for a move the rename, then every owner
// (index.ts run), one at a time so the second's checks see the first's
// folder where it went. The core's, for whoever asks: the folder-move
// module's routes (through ModuleHost.relocation) and a project's root
// folder renamed (PATCH /projects/:id, projects/folder-name.ts). Free of
// Express: a refusal comes back as Hestia's error body and its status.

export type MoveOutcome<T> = FolderMoveOutcome<T>;
export type MoveRefused = Extract<FolderMoveOutcome<never>, { ok: false }>;

export type FolderMover = {
  /** Checks `raw` (a FolderMoveRequest as sent) and says what each owner would change; nothing written. */
  plan(raw: unknown): Promise<MoveOutcome<{ request: FolderMoveRequest; owners: FolderMoveOwnerPlan[] }>>;
  /** Checks `raw`, renames the folder (`move`), updates every owner. */
  move(raw: unknown): Promise<MoveOutcome<FolderMoveResult>>;
  /** The failed owners of a journalled run again; folder_move_not_found when there is no such run. */
  retry(id: string): Promise<MoveOutcome<FolderMoveResult>>;
};

export type FolderMoverDeps = FolderMoveChecks & {
  relocation: Pick<Relocation, 'plan' | 'run' | 'retry'>;
  /** Renames the folder (fs.rename); tests hand in their own. */
  rename?: (from: string, to: string) => Promise<void>;
};

const TEXT: Record<FolderMoveError, MessageKey> = {
  folder_move_invalid: 'relocation.error.invalid',
  folder_move_from_missing: 'relocation.error.fromMissing',
  folder_move_from_still_there: 'relocation.error.fromStillThere',
  folder_move_to_exists: 'relocation.error.toExists',
  folder_move_to_missing: 'relocation.error.toMissing',
  folder_move_to_parent_missing: 'relocation.error.toParentMissing',
  folder_move_into_itself: 'relocation.error.intoItself',
  folder_move_cross_device: 'relocation.error.crossDevice',
  folder_move_busy: 'relocation.error.busy',
  folder_move_protected: 'relocation.error.protected',
  folder_move_not_found: 'relocation.error.notFound',
};

/** A refusal as Hestia's error body (contract/errors.ts) and, when busy, which sessions (FolderMoveRefusal). */
export function refused(status: MoveRefused['status'], code: FolderMoveError, busy?: FolderMoveRefusal['busy']): MoveRefused {
  const message = t(TEXT[code], { count: String(busy?.length ?? 0) });
  return { ok: false, status, refusal: { code, message, ...(busy ? { params: { count: String(busy.length) }, busy } : {}) } };
}

/** What rename(2) said, as the refusal it is; null for anything else. */
function renameRefusal(error: unknown): MoveRefused | null {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'EXDEV') return refused(409, 'folder_move_cross_device');
  if (code === 'ENOENT') return refused(409, 'folder_move_from_missing');
  if (code === 'EEXIST' || code === 'ENOTEMPTY') return refused(409, 'folder_move_to_exists');
  return null;
}

export function createFolderMover(deps: FolderMoverDeps): FolderMover {
  const renameFolder = deps.rename ?? rename;
  let moves: Promise<unknown> = Promise.resolve();
  const serially = <T>(work: () => Promise<T>): Promise<T> => {
    const next = moves.then(work, work);
    moves = next.catch(() => undefined);
    return next;
  };

  return {
    async plan(raw) {
      const checked = await checkMove(raw, deps);
      if (!checked.ok) return refused(checked.status, checked.error, checked.busy);
      return { ok: true, value: { request: checked.request, owners: await deps.relocation.plan(checked.request) } };
    },
    move(raw) {
      return serially(async () => {
        const checked = await checkMove(raw, deps);
        if (!checked.ok) return refused(checked.status, checked.error, checked.busy);
        const { request } = checked;
        // The rename runs inside the relocation's turn, so the folder is on the move
        // (relocation.moving) from before it until every owner has the new path.
        const before = request.mode === 'move' ? () => renameFolder(request.from, request.to) : undefined;
        try {
          // Past the rename the folder is where `to` says: an owner failing is reported, never undone (ADR 0102 §7).
          return { ok: true as const, value: await deps.relocation.run(request, before) };
        } catch (error) {
          const refusal = renameRefusal(error);
          if (!refusal) throw error;
          return refusal;
        }
      });
    },
    retry(id) {
      return serially(async () => {
        const result = await deps.relocation.retry(id);
        return result ? { ok: true as const, value: result } : refused(404, 'folder_move_not_found');
      });
    },
  };
}
