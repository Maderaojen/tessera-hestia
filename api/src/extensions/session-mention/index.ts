import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { sessionLink } from '../../contract/links.js';
import { SESSION_MENTION_CAPABILITY, SESSION_MENTION_MODULE_ID, SESSION_MESSAGE_LIMITS } from '../../contract/sessionMention.js';
import { t } from '../../i18n/index.js';
import type { HestiaModule, ModuleHost, ModuleRelaySettled } from '../../module-host/types.js';
import { createSessionMentionRouter } from './router.js';
import { createSessionMention, emptyRelayState, RelayError, type MentionedSession, type RelayState, type SessionMentionDeps } from './service.js';

// Calling another 工作階段 from a conversation (ADR 0064 §10). The composer's `@` card asks what to tell its LLM
// (POST /api/session-mention/mention: the other's fixed id and the command
// to read it, `hestia conversation show`, or to pass it a message,
// `hestia session send`); the message itself is queued
// (POST /api/session-mention/messages) and typed into the other CLI as one
// line pointing at its file, once that CLI is idle (service.ts). Kept in
// the state folder's session-mention.json and session-mention/. A built-in
// module on the module host's ports (ADR 0070).
//
// Taking it out: this folder, contract/sessionMention.ts, its tagged lines
// in main.ts and i18n/messages.ts and its text files; `hestia session
// send` then says the backend doesn't know the route. Its files stay on
// disk.
//
// Also the queue Hestia's own words to a session go through
// (`sessionRelay`, ModuleHost.sessions.relay, ADR 0107: the ledger telling
// a conversation its ticket's worktree is open); how each ended is told to
// the host's listeners. Without this extension there is no such queue and
// the asker does without (the ledger starts a new agent instead).

/** How often the queue moves a step. */
const ADVANCE_MS = 2_000;

function decode(raw: unknown): RelayState {
  const value = raw as Partial<RelayState> | null;
  return {
    messages: Array.isArray(value?.messages) ? value.messages : [],
    exchanges: value?.exchanges && typeof value.exchanges === 'object' ? value.exchanges : {},
    ...(Array.isArray(value?.recent) ? { recent: value.recent } : {}),
  };
}

async function mentioned(host: ModuleHost, id: string): Promise<MentionedSession | null> {
  const titled = await host.sessions.title(id);
  if (!titled) return null;
  const folder = titled.cwd.split('/').filter(Boolean).at(-1) ?? titled.cwd;
  return { id, name: titled.name, project: titled.project ?? folder };
}

export function createSessionMentionModule(host: ModuleHost, options: Partial<SessionMentionDeps> = {}): HestiaModule {
  const messagesDir = path.join(host.stateDir, 'session-mention');
  const settledListeners: ((settled: ModuleRelaySettled) => void)[] = [];
  const store = jsonFileStore<RelayState>({ path: path.join(host.stateDir, 'session-mention.json'), empty: emptyRelayState, decode, mode: 0o600 });
  const service = createSessionMention({
    now: () => new Date(),
    newId: () => randomUUID(),
    command: host.paths.command,
    load: () => store.load(),
    save: (state) => store.save(state),
    session: (id) => mentioned(host, id),
    async writeMessage(id, body) {
      await mkdir(messagesDir, { recursive: true, mode: 0o700 });
      const file = path.join(messagesDir, `${id}.md`);
      await writeFile(file, body, { mode: 0o600 });
      return file;
    },
    ready: (id, now) => host.sessions.readyForInput(id, now),
    send: (id, text) => host.sessions.send(id, text),
    delivered: (id, text, since) => host.sessions.delivered(id, text, since),
    ...(host.sessions.cliRunning ? { running: (id: string) => host.sessions.cliRunning!(id) } : {}),
    settled(settled) {
      for (const listener of settledListeners) listener(settled);
    },
    notifyLimit(a, b) {
      const body = t('sessionMention.push.limitBody', { a: a.name, b: b.name, rounds: SESSION_MESSAGE_LIMITS.perExchange / 2 });
      void host.push.send({ title: t('sessionMention.push.limitTitle'), body, url: sessionLink(a.id), tag: `${a.id}:relay-limit` }, { event: 'session_mention.limit' })
        .catch((error: unknown) => console.warn('[session-mention] push failed', error));
    },
    ...options,
  });
  return {
    id: SESSION_MENTION_MODULE_ID,
    capabilities: [SESSION_MENTION_CAPABILITY],
    routes: [{ path: '/session-mention', router: createSessionMentionRouter(service, host) }],
    sessionRelay: {
      async relay({ to, text, tag, endedAfterMs }) {
        try {
          return { ok: true, ...(await service.relay({ to, text, tag, ...(endedAfterMs !== undefined ? { endedAfterMs } : {}) })) };
        } catch (error) {
          if (error instanceof RelayError) return { ok: false, code: error.code };
          throw error;
        }
      },
      onSettled(listener) {
        settledListeners.push(listener);
      },
    },
    start() {
      host.schedule?.every({ id: 'session-mention.advance', everyMs: ADVANCE_MS, run: () => service.advance() });
    },
  };
}
