import type { ModuleConversationsChange, ModuleHost } from '../../module-host/types.js';
import { publishRecap } from './events.js';
import type { RecapPorts } from './ports.js';
import { recapRunConfig, runRecapBatch } from './runner.js';
import { createRecapScheduler, type RecapScheduler } from './scheduler.js';
import { recapRunnerDir, recapSettingsPath, recapSettingsStore, recapSettingsWithAssist } from './settings-store.js';
import { createRecapStore, type RecapStore } from './store.js';

// The one place recap/ meets the rest of the app, all through the host's
// ports (module-host/types.ts): the sessions' conversations and their
// changes, the AI-assist account and its catalog, the CLI processor on the
// chosen account and what is known of its quota, and the folder beside the
// archive the recap files go in.

/** What the recaps need of the host: the ports a host of before 2026-12-17 doesn't have. */
export type RecapHost = Pick<ModuleHost, 'stateDir'> & {
  processors: Required<Pick<ModuleHost['processors'], 'cliOn' | 'cliAccount'>>;
  conversations: NonNullable<ModuleHost['conversations']>;
  dialogue: NonNullable<ModuleHost['dialogue']>;
  assist: NonNullable<ModuleHost['assist']>;
};

/** The host's ports the recaps need, or null when it lacks one (the module then isn't loaded). */
export function recapHost(host: ModuleHost): RecapHost | null {
  const { processors, conversations, dialogue, assist } = host;
  if (!processors.cliOn || !processors.cliAccount || !conversations || !dialogue || !assist) return null;
  return { stateDir: host.stateDir, processors: { cliOn: processors.cliOn, cliAccount: processors.cliAccount }, conversations, dialogue, assist };
}

export function recapPorts(host: RecapHost, store: RecapStore): RecapPorts {
  const config = recapRunConfig(recapRunnerDir(host.stateDir));
  return {
    conversations: host.conversations,
    assist: host.assist,
    cliAccount: (profileId) => host.processors.cliAccount(profileId),
    store,
    runBatch: ({ profileId, model, effort, prompt }) => runRecapBatch(host.processors.cliOn({ profileId, model, effort, ...config }), prompt),

    now: () => new Date(),
    publish: publishRecap,
  };
}

/** The recaps on this host: their files, their scheduler, and starting it. */
export function createRecap(host: RecapHost): { store: RecapStore; scheduler: RecapScheduler; start(): void } {
  const store = createRecapStore(host.dialogue);
  // The account, model and effort are the AI-assist ones (ADR 0066 §1).
  const scheduler = createRecapScheduler(recapPorts(host, store), recapSettingsWithAssist(recapSettingsStore(recapSettingsPath(host.stateDir)), host.assist));
  return {
    store,
    scheduler,
    start() {
      watchSessions(scheduler, host.conversations.onChanged);
      host.assist.onChanged((change) => void scheduler.accountChoiceChanged(change).catch((err: unknown) => console.error('[recap] account change failed', err)));
      void scheduler.start().catch((err: unknown) => console.error('[recap] start failed', err));
    },
  };
}

type SessionSeen = { fingerprints: Record<string, string>; replying: string | null };

/**
 * Tells the scheduler what session changes mean for recaps: a conversation
 * whose turns changed (its fingerprint) starts its idle wait over; a
 * reply finishing, or a session back from the trash, has its plans worked
 * out again; a deleted session leaves the queue.
 */
export function watchSessions(scheduler: RecapScheduler, observe: (listener: (change: ModuleConversationsChange) => void) => () => void): () => void {
  const seen = new Map<string, SessionSeen>();
  const report = (work: Promise<void>) => void work.catch((err: unknown) => console.error('[recap] session update failed', err));
  return observe((change) => {
    const { sessionId } = change;
    if (change.type === 'deleted') {
      seen.delete(sessionId);
      scheduler.sessionRemoved(sessionId);
      return;
    }
    const now: SessionSeen = { fingerprints: change.fingerprints, replying: change.replyingConversationId };
    const before = seen.get(sessionId);
    seen.set(sessionId, now);
    if (!before) {
      // Nothing to compare with yet (seen first since start-up): only the
      // conversation in use can be changing.
      if (change.activeConversationId) report(scheduler.conversationChanged(sessionId, change.activeConversationId));
      if (change.type === 'restored') report(scheduler.sessionChanged(sessionId));
      return;
    }
    for (const [conversationId, fingerprint] of Object.entries(now.fingerprints)) {
      if (before.fingerprints[conversationId] !== fingerprint) report(scheduler.conversationChanged(sessionId, conversationId));
    }
    if (before.replying !== now.replying || change.type === 'restored') report(scheduler.sessionChanged(sessionId));
  });
}
