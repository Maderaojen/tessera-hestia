import { FOLDER_MOVE_CAPABILITY, FOLDER_MOVE_MODULE_ID } from '../../contract/folderMove.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createFolderMoveRouter } from './router.js';

// 搬移或改名資料夾 (ADR 0102; 「移除方式」 there):
// moving or renaming a project's folder on this host (`move`), or pointing
// Hestia at where a folder moved outside it went (`relink`), and every
// place that remembers a path in it updated — the sessions (so they can be
// resumed), the projects, the CLI's own conversations and memory, the
// modules' records — by the owners registered with the core's relocation
// (src/relocation/). Checks before anything is written (the core's
// relocation/checks.ts, through the module host): the paths, Hestia's own
// and the system's folders, the folders on disk, the sessions still
// running there. Routes under /api/folder-move, only the user's own login
// (router.ts); GET /meta lists FOLDER_MOVE_CAPABILITY.
//
// A built-in module (ADR 0070): of the core only the module host —
// `relocation` (planMove, move, retryMove) and `auth.requireLogin`.
// Without `relocation` (an older host) it adds nothing.
//
// Taking it out: this folder and its line in main.ts (// extension:folder-move);
// its words (folderMove.json) are the core's, as a project's renamed folder
// is refused with them too. The core's relocation and
// the owners' plan/apply stay and do nothing; resuming a session whose
// folder is gone answers recovery_cwd_missing as before (its `cwd` param
// unused).

export function createFolderMoveModule(host: ModuleHost): HestiaModule | null {
  const relocation = host.relocation;
  if (!relocation) return null;
  const router = createFolderMoveRouter({ relocation, requireLogin: host.auth.requireLogin });
  return { id: FOLDER_MOVE_MODULE_ID, capabilities: [FOLDER_MOVE_CAPABILITY], routes: [{ path: '/folder-move', router }] };
}
