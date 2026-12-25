import { copyFile, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { formatMechanicalBrief } from './brief.js';
import { handoffMessageKind } from '../../contract/continuity.js';
import { createContinuity, type Continuity } from './engine.js';
import { decodeContinuityState, emptyContinuityState } from './state.js';
import type { ContinuityPorts } from './ports.js';
import type { ModuleHost, ModuleSendOutcome, ModuleSendResult, ModuleSession } from '../../module-host/types.js';

// The one place continuity/ meets the rest of the app.

/** The host with the ports the module can't do without that a stand-in may lack. */
export type ContinuityHost = ModuleHost & { conversations: NonNullable<ModuleHost['conversations']> };

/** The host as the module needs it, or null when it lacks one of those (the module then isn't loaded). */
export function continuityHost(host: ModuleHost): ContinuityHost | null {
  return host.conversations ? { ...host, conversations: host.conversations } : null;
}

// Where briefs are written, inside the session's own folder so every CLI
// can read and write them without leaving its workspace. The folder ignores
// itself, so it never shows up in git.
const BRIEF_DIR = path.join('.hestia', 'handoffs');
// A brief path from a port call: only ever a file directly in BRIEF_DIR.
function briefPath(session: Pick<ModuleSession, 'cwd'>, file: string): string {
  const resolved = path.resolve(session.cwd, file);
  if (path.dirname(resolved) !== path.resolve(session.cwd, BRIEF_DIR) || !resolved.endsWith('.md')) {
    throw new Error(`not a handoff brief: ${file}`);
  }
  return resolved;
}

/** What a send came to for the engine: held is tried again later; typing it threw is thrown on; anything else has failed, and why goes in the history. */
export function sendOutcomeOf(outcome: ModuleSendOutcome): ModuleSendResult {
  if (outcome.status === 'sent') return { status: 'sent' };
  if (outcome.status === 'held') return { status: 'blocked', reason: outcome.reason };
  const reason = outcome.message ?? outcome.status;
  if (outcome.status === 'failed' && outcome.code === 'send_failed') throw new Error(reason);
  return { status: 'failed', reason };
}

/** Everything the engine needs, from the host's ports (module-host/types.ts). */
export function continuityPorts(host: ContinuityHost): ContinuityPorts {
  const { accounts, conversations, files, git, sessionCli, sessions } = host;
  const requireSession = async (sessionId: string): Promise<ModuleSession> => {
    const session = await sessions.get(sessionId);
    if (!session) throw new Error('session not found');
    return session;
  };
  return {
    async listSessionIds() {
      return (await sessions.list()).map((session) => session.id);
    },

    readSession: (sessionId) => sessionCli.state(sessionId),
    readLimitHit: (sessionId) => sessionCli.limitHit(sessionId),

    async send(sessionId, text) {
      return sendOutcomeOf(await sessions.send(sessionId, text));
    },

    // All about a usage limit and what's done about it (wording kind 'limit').
    notify: (sessionId, body, event) => sessions.notify(sessionId, { body, topic: 'continuity', event }),

    now: () => new Date(),

    readQuota: (accountId) => accounts.quota.remaining(accountId),
    recordAccountLimit: (accountId, until) => accounts.quota.recordLimit(accountId, until),
    accountLimitedUntil: (accountId) => accounts.quota.limitedUntil(accountId),

    refreshQuota() {
      void accounts.quota.refresh().catch((err: unknown) => console.warn('[continuity] quota refresh failed', err));
    },

    listProfiles: () => accounts.launchProfiles(),

    interrupt: (sessionId) => sessionCli.interrupt(sessionId),
    switchProfile: (sessionId, profileId, options) => sessionCli.handOff(sessionId, profileId, options),
    launchProfile: (sessionId, profileId, options) => sessionCli.relaunch(sessionId, profileId, options),
    firstMessage: host.firstMessage,

    async readHandoffConversation(sessionId, handoffId) {
      const session = await sessions.get(sessionId);
      const all = await conversations.ofSession(sessionId) ?? [];
      const found = all.find((conversation) => conversation.handoff?.handoffId === handoffId);
      if (!session || !found?.handoff) return null;
      const briefFile = found.handoff.briefFile;
      return {
        conversationId: found.conversationId,
        latest: all.every((conversation) => conversation.sequence <= found.sequence),
        turns: found.turns.length,
        endedAt: found.endedAt,
        endReason: found.endReason,
        profileId: found.launch?.profileId ?? null,
        permissionMode: found.launch?.permissionMode ?? null,
        record: found.handoff,
        briefPath: briefFile ? path.join(session.cwd, briefFile) : null,
      };
    },

    async prepareBrief(sessionId, handoffId) {
      const session = await requireSession(sessionId);
      const dir = path.join(session.cwd, BRIEF_DIR);
      await files.mkdirPrivate(dir);
      await writeFile(path.join(session.cwd, '.hestia', '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined);
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
      const file = path.join(BRIEF_DIR, `${stamp}-${handoffId.slice(0, 8)}.md`);
      return { file, absolute: path.join(session.cwd, file) };
    },

    async findBrief(sessionId, file) {
      const session = await requireSession(sessionId);
      const target = briefPath(session, file);
      const found = await readFile(target, 'utf-8').catch(() => null);
      if (found !== null) return found;
      const stray = await findStrayBrief(session.cwd, path.basename(target));
      if (!stray) return null;
      await rename(stray, target).catch(async () => {
        await copyFile(stray, target);
        await rm(stray, { force: true });
      });
      console.warn(`[continuity] session ${sessionId}: brief found at ${stray}, moved to ${target}`);
      return readFile(target, 'utf-8').catch(() => null);
    },

    async writeBrief(sessionId, file, content) {
      const session = await requireSession(sessionId);
      await files.writePrivate(briefPath(session, file), content);
    },

    markHandoffSegment: (sessionId, conversationId, record) => conversations.recordHandoff(sessionId, conversationId, record),

    async readBriefMeta(sessionId, file) {
      const session = await requireSession(sessionId);
      const target = briefPath(session, file);
      const [text, info] = await Promise.all([readFile(target, 'utf-8'), stat(target)]).catch(() => [null, null] as const);
      return text === null || !info ? null : { text, modifiedAt: info.mtime.toISOString() };
    },

    async mechanicalBrief(sessionId, handoff) {
      const session = await requireSession(sessionId);
      const conversation = (await conversations.ofSession(sessionId))?.find((item) => item.conversationId === handoff.fromConversationId);
      const turns = conversation?.turns ?? [];
      const fromLabel = handoff.fromProfileId
        ? (await accounts.launchProfiles()).find((profile) => profile.id === handoff.fromProfileId)?.label ?? handoff.fromProfileId
        : null;
      const now = new Date();
      // Where the conversation can be read, not a copy of it (ADR 0023).
      const view = await conversations.places(session.id, handoff.fromConversationId);
      // The brief is about the work: the handoff's own request to write it
      // stays in the full record only.
      const work = turns.filter((turn) => !isHandoffRequest(turn.user.text));
      const last = work.at(-1);
      // A CLI that doesn't mark an interrupted reply (Codex) was still
      // interrupted if the handoff did it, after that turn began.
      const interruptedByHandoff = !!handoff.interruptedAt && !!last?.user.at && Date.parse(last.user.at) < Date.parse(handoff.interruptedAt);
      const lastTurn = handoff.trigger === 'limit_hit' ? 'limit_hit'
        : !last ? 'none'
          : last.assistant.interrupted || interruptedByHandoff ? 'interrupted' : 'complete';
      return formatMechanicalBrief({
        handoff, fromLabel, cwd: session.cwd, now, turns: work, lastTurn,
        upstream: { sessionId: session.id, conversationId: handoff.fromConversationId, view },
        git: await git.workingState?.(session.cwd) ?? null,
      });
    },

    briefAddendum: (sessionId) => sessions.briefAddendum(sessionId),

    checkDelivered: (sessionId, text, since) => sessions.delivered(sessionId, text, since),
  };
}

// The handoff's own request to write the brief, whole or as much of it as arrived.
export function isHandoffRequest(text: string): boolean {
  return handoffMessageKind(text) === 'write_brief';
}

// A brief the CLI wrote under the right name in the wrong place: the
// working folder itself or one level down, matched by the handoff id at
// the end of the name (a CLI that misread the path may also have mangled
// its start, as Codex 0.160.0 once did with a prompt whose head was lost).
// A `<brief>.conversation.md` is never one: handoffs before ADR 0023 wrote
// the whole conversation out beside the brief, and those files are left.
async function findStrayBrief(cwd: string, name: string): Promise<string | null> {
  const suffix = name.slice(name.lastIndexOf('-'));
  const matches = (entry: string) => entry === name || (entry.endsWith(suffix) && !entry.endsWith('.conversation.md'));
  const dirs = [cwd];
  for (const entry of await readdir(cwd, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') dirs.push(path.join(cwd, entry.name));
  }
  for (const dir of dirs) {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.isFile() && matches(entry.name)) return path.join(dir, entry.name);
    }
  }
  return null;
}

/** Continuity on this host: its engine over the host's ports, its state in continuity.json (Hestia's state folder). */
export function createContinuityOn(host: ContinuityHost): Continuity {
  const store = jsonFileStore({ path: path.join(host.stateDir, 'continuity.json'), empty: emptyContinuityState, decode: decodeContinuityState });
  return createContinuity(continuityPorts(host), store);
}
