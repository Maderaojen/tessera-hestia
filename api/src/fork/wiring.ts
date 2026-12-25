import { writeFile } from 'node:fs/promises';
import { mkdirPrivate, writePrivateFile } from '../files/privateFile.js';
import path from 'node:path';
import { FORK_PATH } from '../config.js';
import { folderInProject } from '../files/project-roots.js';
import type { Fork } from '../contract/fork.js';
import { sessionLink } from '../contract/links.js';
import { readWorkingState, repoInfo } from '../git/repo-reader.js';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { permissionModes } from '../permission-modes/service.js';
import { t } from '../i18n/index.js';
import * as push from '../push/index.js';
import * as registry from '../registry/index.js';
import { registerBriefAddendum } from '../services/brief-addendum.js';
import { registerTmuxEnv } from '../services/tmux-env.js';
import { profileLabel, spawnedWorkPorts } from '../spawn/child-ports.js';
import * as spawnSession from '../spawn/session.js';
import * as spawnWorkspace from '../spawn/workspace.js';
import { activeConversation } from '../sync/binding.js';
import { conversationForkBlocked } from '../runtimes/conversation-blocks.js';
import { formatForkAddendum } from './brief.js';
import { createForkEngine, decodeForkState, emptyForkState, type ForkEngine } from './engine.js';
import { openForkOf } from './policy.js';
import type { ForkPorts } from './ports.js';
import { appSend, checkDelivered } from '../services/app-send.js';

// The one place fork/ meets the rest of the app.

// The tmux variable a branch line finds its fork by (`hestia conversation show --upstream`).
export const FORK_ENV = 'HESTIA_FORK_ID';

// Only ever under the branch line's own .hestia/forks/<id>/.
async function ensureForkDir(fork: Pick<Fork, 'id' | 'briefFile' | 'workspace'>): Promise<void> {
  const dir = path.join(fork.workspace.path, '.hestia', 'forks', fork.id);
  if (path.dirname(path.resolve(fork.briefFile)) !== dir) throw new Error(`not a branch line's brief: ${fork.briefFile}`);
  await mkdirPrivate(dir);
  // The folder ignores itself, so it never shows up in git (or as uncommitted work).
  await writeFile(path.join(fork.workspace.path, '.hestia', '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined);
}

export const forkPorts: ForkPorts = {
  ...spawnedWorkPorts(),

  async readParent(sessionId) {
    const session = await registry.getSession(sessionId);
    if (!session) return null;
    const conversation = activeConversation(session);
    const profileId = conversation?.launchProfile?.id ?? null;
    return {
      cwd: session.cwd,
      projectId: session.projectId,
      tmuxName: session.tmuxName,
      title: session.alias?.trim() || session.tmuxName,
      conversationId: conversation?.id ?? null,
      turns: conversation?.turns.length ?? 0,
      profileId,
      profileLabel: await profileLabel(profileId),
      forkBlocked: conversation ? conversationForkBlocked(conversation) : 'conversation_unforkable',
    };
  },

  planWorkspace: ({ shared, ...input }) => spawnWorkspace.planWorkspace('fork', { ...input, isolation: shared ? 'shared' : 'worktree' }),

  folderInProject,

  async parentDirtyFiles(parentCwd) {
    const info = await repoInfo(parentCwd).catch(() => null);
    if (!info) return null;
    // Repo-wide: the worktree is the whole repo, not just this subfolder.
    return (await readWorkingState(info.toplevel, '')).files;
  },

  async writeBrief(fork, content) {
    await ensureForkDir(fork);
    await writePrivateFile(fork.briefFile, content);
  },

  ensureChildSession: (input) => spawnSession.ensureSession({
    sessionId: input.sessionId, cwd: input.cwd, projectId: input.projectId, alias: input.alias,
    env: { [FORK_ENV]: input.fork.id }, source: 'fork', detail: { forkId: input.fork.id },
    forkOrigin: {
      forkId: input.fork.id,
      fromSessionId: input.fork.origin.sessionId,
      fromConversationId: input.fork.origin.conversationId,
      // A folder asked for (a ticket's workspace) isn't the main line's.
      sharedFolder: input.fork.workspace.isolation === 'shared' && !input.fork.folder,
    },
  }),

  launch: (sessionId, profileId, from, permissionMode) => spawnSession.launch(sessionId, profileId, 'fork', from ?? undefined, permissionMode),
  launchPermissionMode: ({ sessionId, profileId, requested }) => permissionModes.launchModeForProfile({
    sessionId, profileId, ...(requested ? { requested } : {}),
  }),
  closeChild: (sessionId, force) => spawnSession.closeSession(sessionId, 'fork', { force }),
  workspaceRemovable: (workspace) => spawnWorkspace.removalRefusal(workspace, { deleteBranch: true }),
  removeWorkspace: (workspace) => spawnWorkspace.removeWorkspace(workspace, { deleteBranch: true }),

  // The app's own send and read-back (services/app-send.ts).
  send: (sessionId, text) => appSend(sessionId, text),
  checkDelivered: (sessionId, text, since) => checkDelivered(sessionId, text, since),

  async notify(fork, body, event) {
    // A branch line that failed (fork.needs_you), or left a worktree behind (fork.progress).
    await push.sendToAll(
      { title: t('fork.push.title', { title: fork.title }), body, url: sessionLink(fork.origin.sessionId, { fork: fork.id }), tag: `fork:${fork.id}` },
      { event, sessionId: fork.origin.sessionId },
    );
  },
};

export const forkStore = jsonFileStore({ path: FORK_PATH, empty: emptyForkState, decode: decodeForkState });

export const fork: ForkEngine = createForkEngine(forkPorts, forkStore);

// A branch line's tmux made again (a dead one recovered, a switch that
// found it gone) carries its fork again, as the first one did.
registerTmuxEnv(async (sessionId): Promise<Record<string, string>> => {
  const own = openForkOf(await fork.list({ sessionId }), sessionId);
  return own ? { [FORK_ENV]: own.id } : {};
});

// Continuity handing a branch line's tmux to another profile: the CLI
// taking over is told it is a branch line, and where the upstream is.
registerBriefAddendum(async (sessionId) => {
  const own = openForkOf(await fork.list({ sessionId }), sessionId);
  return own ? formatForkAddendum(own) : null;
});
