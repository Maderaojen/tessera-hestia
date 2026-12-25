import { randomBytes, randomUUID } from 'node:crypto';
import { profileHeadroom } from '../account-status/limits.js';
import * as launchScreen from '../launch-guard/screen.js';
import type { LaunchScreenKind } from '../runtimes/launch-screen.js';
import { getLaunchProfileCatalog } from '../launch-profiles/index.js';
import { readUpstream } from '../upstream/view.js';
import * as spawnSession from './session.js';
import * as spawnWorkspace from './workspace.js';

// The half of a delegation's and a branch line's ports that is the same
// for both (fork/wiring.ts, delegation/wiring.ts spread it into theirs):
// ids, the launch profiles, an account's headroom (account-status/limits.ts),
// the workspace, the upstream, the child session and its screen.

/** A launch profile's label, or its id when there is no such profile any more. */
export async function profileLabel(profileId: string | null): Promise<string | null> {
  if (!profileId) return null;
  return (await getLaunchProfileCatalog()).profiles.find((profile) => profile.id === profileId)?.label ?? profileId;
}

export function spawnedWorkPorts() {
  return {
    now: () => new Date(),
    newId: () => randomBytes(4).toString('hex'),
    newSessionId: () => randomUUID(),

    async listProfiles() {
      return (await getLaunchProfileCatalog()).profiles.map((profile) => ({ id: profile.id, label: profile.label }));
    },

    // Read only: the account-status snapshot and the limit hits seen on the account.
    async readQuota(profileId: string) {
      const profile = (await getLaunchProfileCatalog()).profiles.find((candidate) => candidate.id === profileId);
      return profile ? profileHeadroom(profile) : { remainingPercent: null, limitedUntil: null };
    },

    ensureWorkspace: (workspace: Parameters<typeof spawnWorkspace.ensureWorkspace>[0]) => spawnWorkspace.ensureWorkspace(workspace),
    readUpstream: (sessionId: string, conversationId: string, upTo: number | null) => readUpstream(sessionId, conversationId, upTo),

    readChild: (sessionId: string) => spawnSession.readSession(sessionId),
    answerTrust: (sessionId: string) => spawnSession.answerTrust(sessionId),
    // The launch guard's looks at the pane (ADR 0030), shared with continuity.
    readScreen: (sessionId: string) => launchScreen.readScreen(sessionId),
    answerScreen: (sessionId: string, kind: LaunchScreenKind, choice: string) => launchScreen.answerScreen(sessionId, kind, choice),
  };
}
