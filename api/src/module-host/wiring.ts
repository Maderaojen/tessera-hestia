import { pickProfile } from '../account-status/limits.js';
import { delegation } from '../delegation/wiring.js';
import { fork } from '../fork/wiring.js';
import { getLaunchProfileCatalog } from '../launch-profiles/index.js';
import { folderInProject } from '../files/project-roots.js';
import { appSend, checkDelivered } from '../services/app-send.js';
import { queueSend } from '../services/queuedSend.js';
import { spawnedWorkPorts } from '../spawn/child-ports.js';
import { createOwnStarts } from '../spawn/own-start.js';
import * as spawnSession from '../spawn/session.js';
import { readUpstream } from '../upstream/view.js';
import type { ModuleConversationPlaces, ModuleHost } from './types.js';

// The module host's composition root for what needs another wiring.
// Branch lines a module starts for the user (ModuleHost.forks): the ledger's
// 分出去 (ADR 0078 §2, docs/specs/work-ledger.md §12 「分出去」) — the very
// start POST /forks makes (fork/engine.ts), with the two things only the
// backend asks for: a folder to work in, and a new conversation instead of
// the CLI's own fork.

export const moduleForks: NonNullable<ModuleHost['forks']> = {
  async start(input) {
    const result = await fork.startFork({
      parentSessionId: input.parentSessionId,
      title: input.title,
      instruction: input.instruction,
      fresh: input.fresh,
      ...(input.folder ? { folder: input.folder } : {}),
      ...(input.confirmLowQuota ? { confirmLowQuota: true } : {}),
    });
    if (!result.ok) return { ok: false, status: result.status, code: result.code, message: result.message, ...(result.params ? { params: result.params } : {}) };
    const { id, childSessionId, title, memory } = result.fork;
    return { ok: true, id, childSessionId, title, memory };
  },
};

/** Where a conversation can be read (ModuleHost.conversations.places). */
export async function conversationPlaces(sessionId: string, conversationId: string): Promise<ModuleConversationPlaces> {
  const { archiveFile, transcriptFile, transcriptFormat, recapFile } = await readUpstream(sessionId, conversationId, null);
  return { archiveFile, transcriptFile, transcriptFormat, recapFile };
}

/**
 * The launch profile a system delegation, or a conversation started for
 * the person (ModuleHost.sessions.start), runs on: the choice
 * (contract/handover.ts) among this host's launch profiles
 * (account-status/limits.ts pickProfile); null when none can run.
 */
export async function delegationProfile(choice: string, now = new Date()): Promise<string | null> {
  return pickProfile(choice, (await getLaunchProfileCatalog()).profiles, now);
}

// Delegations the system starts (ModuleHost.delegations, ADR 0107): the
// ledger's ticket let into a worktree place after its conversation ended —
// the start POST /delegations makes, as initiator `system`.
export const moduleDelegations: NonNullable<ModuleHost['delegations']> = {
  async start(input) {
    const profileId = await delegationProfile(input.profile);
    if (!profileId) return { ok: false, code: 'launch_profile_unavailable', message: `no launch profile for ${input.profile} can run now` };
    const result = await delegation.startDelegation({
      parentSessionId: input.parentSessionId, task: input.task, title: input.title, cwd: input.folder, profileId,
      ...(input.ticketWorktree ? { ticketWorktree: true } : {}),
    }, 'system');
    return result.ok ? { ok: true, id: result.delegation.id, profileId, childSessionId: result.delegation.childSessionId! } : { ok: false, code: result.code, message: result.message };
  },
  async profileExists(id) {
    return (await getLaunchProfileCatalog()).profiles.some((profile) => profile.id === id);
  },
};

// A conversation of the person's own started for them (ModuleHost.sessions.start,
// spawn/own-start.ts): made, launched and told its first message as a
// delegation's start does, but a plain session of the project.
const ownStarts = createOwnStarts({
  ...spawnedWorkPorts(),
  folderInProject,
  createSession: ({ sessionId, cwd, projectId, alias }) => spawnSession.ensureSession({
    sessionId, cwd, projectId, alias, env: {}, source: 'app', detail: { ownStart: true },
  }),
  launch: (sessionId, profileId) => spawnSession.launch(sessionId, profileId, 'app'),
  send: (sessionId, text) => appSend(sessionId, text),
  checkDelivered: (sessionId, text, since) => checkDelivered(sessionId, text, since),
  async hold(sessionId, message) {
    const held = await queueSend(sessionId, message, []);
    return held.ok ? { ok: true } : { ok: false, code: held.code };
  },
});

/** Stopping: first messages not typed yet are put on record for the next run (main.ts). */
export const handOverOwnStarts = () => ownStarts.handOverAll();

export const moduleSessionStart: NonNullable<ModuleHost['sessions']['start']> = async (input) => {
  const profileId = await delegationProfile(input.profile);
  if (!profileId) return { ok: false, code: 'launch_profile_unavailable', message: `no launch profile for ${input.profile} can run now` };
  const started = await ownStarts.start({ projectId: input.projectId, folder: input.folder, title: input.title, message: input.message, profileId });
  return started.ok ? { ok: true, sessionId: started.sessionId, profileId } : started;
};
