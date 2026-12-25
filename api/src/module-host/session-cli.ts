import { accountOfProfile } from '../account-status/limits.js';
import * as registry from '../registry/index.js';
import { interruptReply } from '../services/app-send.js';
import * as transitions from '../services/transitions.js';
import { recordSessionEvent } from '../records/session-events.js';
import { activeConversation, resolvedBinding } from '../sync/binding.js';
import { activeTurnPhase, inTransition } from '../records/types.js';
import type { ModuleHost } from './types.js';

// A session's CLI as a module that acts for the user drives it
// (ModuleHost.sessionCli): where it stands, the usage limit it ran into,
// stopping its reply, and putting another account's CLI in its place. The
// one way a module reaches services/transitions.ts (ADR 0109,
// eslint/module-boundaries.js LIFECYCLE_CALLERS), which keeps the locking
// and the checks; each move is written in the session's events as
// continuity's, whose handoff it is. Nothing here asks what holds the
// session (services/session-holds.ts): a hold's source may read it.

export const moduleSessionCli: ModuleHost['sessionCli'] = {
  async state(id) {
    const session = await registry.getSession(id);
    if (!session) return null;
    const conversation = activeConversation(session);
    const profile = conversation?.launchProfile ?? null;
    const lastTurn = conversation?.turns.at(-1);
    return {
      conversationId: session.activeConversationId ?? null,
      running: session.status === 'ready',
      phase: activeTurnPhase(session),
      switching: inTransition(session),
      profileId: profile?.id ?? null,
      accountId: profile && session.provider ? accountOfProfile(profile) : null,
      lastTurnAt: lastTurn?.assistant.endedAt ?? lastTurn?.assistant.at ?? lastTurn?.user.at ?? null,
      lastSentAt: conversation?.lastUserMessageAt ?? null,
    };
  },

  async limitHit(id) {
    const session = await registry.getSession(id);
    const binding = session && resolvedBinding(session);
    const hit = binding ? await binding.adapter.readLimitHit?.(binding.file) : null;
    return binding && hit ? { conversationId: binding.conversation.id, hit } : null;
  },

  interrupt: interruptReply,

  async handOff(id, profileId, options = {}) {
    const session = await registry.getSession(id);
    if (!session) throw new Error('session not found');
    const result = await transitions.handOff(session, profileId, options);
    await recordSessionEvent({
      sessionId: id, action: options.force ? 'handoff_force' : 'handoff', result: result.ok ? 'ok' : result.code, source: 'continuity',
      detail: {
        profileId, permissionMode: result.ok ? result.permissionMode : options.permissionMode ?? null,
        ...(result.ok && result.permissionFallbackFrom ? { permissionFallbackFrom: result.permissionFallbackFrom } : {}),
      },
    });
    return result.ok ? { ok: true } : { ok: false, reason: result.error, ...(result.replying ? { replying: true as const } : {}) };
  },

  async relaunch(id, profileId, options = {}) {
    const result = await transitions.launch(id, { profileId, ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}) });
    await recordSessionEvent({
      sessionId: id, action: 'handoff_relaunch', result: result.ok ? 'ok' : result.code, source: 'continuity',
      detail: { profileId, permissionMode: result.ok ? result.permissionMode : options.permissionMode ?? null },
    });
    return result.ok ? { ok: true } : { ok: false, reason: result.error };
  },
};
