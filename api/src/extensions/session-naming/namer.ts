import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { JsonFileStore } from '@maderaojen/json-file-store';
import { PROCESSOR_CONTRACT_VERSION, type ProcessorRequest } from '../../contract/processor.js';
import { SESSION_NAME_SUGGESTIONS, type SessionNamingSettings } from '../../contract/sessionNaming.js';
import type { CliProcessorChoice, CliProcessorOptions, ModuleHost, ModuleLocale, ModuleSession } from '../../module-host/types.js';
import { buildNamingPrompt, NAMING_TURNS } from './prompt.js';
import { NAMING_OUTPUT_JSON_SCHEMA, namingParse } from './schema.js';
import type { NamingState } from './store.js';

// Naming sessions.
//
// In the background, one run at a time: a session without an alias is
// named once its first turn is done and it has been quiet a minute, then
// again every NAMING_EVERY_TURNS finished turns, from its latest
// NAMING_TURNS turns, so the name follows what it is doing now. Only
// sessions active since naming was first on here: old ones aren't all
// named at once. A failed run waits longer each time.
//
// On request (重新命名's 建議名稱): a few names at once, for any session,
// given up on when the one asking goes away.

export const NAMING_EVERY_TURNS = 5;
export const NAMING_IDLE_MS = 60_000;
export const NAMING_TICK_MS = 15_000;
export const NAMING_BACKGROUND_TIMEOUT_MS = 120_000;
export const NAMING_SUGGEST_TIMEOUT_MS = 60_000;
const BACKOFF_MS = [10 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

export type NamerPorts = {
  sessions: Omit<ModuleHost['sessions'], 'identify'>;
  processor(options: CliProcessorOptions): Promise<CliProcessorChoice>;
  locale(): ModuleLocale;
  now(): Date;
  // Each run gets an empty folder of its own under it.
  runnerRoot: string;
  /** The host's schedule (ModuleHost.schedule): the tick is a pass on it; left out, it runs only when called. */
  schedule?: ModuleHost['schedule'];
};

export type SuggestResult =
  | { ok: true; titles: string[] }
  | { ok: false; code: 'not_found' | 'assist_no_account' | 'cancelled' }
  | { ok: false; code: 'assist_failed'; reason: string };

export type Namer = {
  start(): void;
  stop(): void;
  /** Works off whatever is due now (the timer calls it; tests call it directly). */
  tick(): Promise<void>;
  suggest(sessionId: string, signal?: AbortSignal): Promise<SuggestResult>;
  getSettings(): Promise<SessionNamingSettings>;
  updateSettings(settings: SessionNamingSettings): Promise<SessionNamingSettings>;
};

const timeOf = (iso: string | null | undefined): number => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? 0 : ms;
};

export function createNamer(ports: NamerPorts, store: JsonFileStore<NamingState>): Namer {
  // The sessions that may come due, by id: what the last change said of them.
  const watched = new Map<string, ModuleSession>();
  let unsubscribe: (() => void) | null = null;
  let timer: { stop(): void } | null = null;
  let ticking: Promise<void> | null = null;

  // Read-modify-write of the state file, one at a time.
  let queue: Promise<unknown> = Promise.resolve();
  const edit = (change: (state: NamingState) => NamingState): Promise<NamingState> => {
    const next = queue.then(async () => {
      const state = change(structuredClone(await store.load()));
      await store.save(state);
      return state;
    });
    queue = next.catch(() => undefined);
    return next;
  };

  function isDue(session: ModuleSession, state: NamingState, now: number): boolean {
    if (!state.auto || session.alias || session.replying || session.finishedTurns < 1) return false;
    if (timeOf(session.lastActivityAt) < timeOf(state.enabledAt)) return false;
    if (now - timeOf(session.lastActivityAt) < NAMING_IDLE_MS) return false;
    const seen = state.sessions[session.id];
    if (seen?.retryAt && timeOf(seen.retryAt) > now) return false;
    // Named before this file knew of it: counted from here.
    if (!seen) return !session.autoTitle;
    return session.finishedTurns - seen.throughTurns >= NAMING_EVERY_TURNS || !session.autoTitle;
  }

  async function name(session: ModuleSession, count: number, timeoutMs: number, signal?: AbortSignal): Promise<SuggestResult> {
    const runnerDir = path.join(ports.runnerRoot, randomUUID());
    try {
      const choice = await ports.processor({ runnerDir, timeoutMs, logTag: 'session-naming', tmpPrefix: 'hestia-naming-' });
      if ('unavailable' in choice) return { ok: false, code: 'assist_no_account' };
      const turns = await ports.sessions.recentTurns(session.id, NAMING_TURNS);
      if (!turns.length) return { ok: true, titles: [] };
      const request: ProcessorRequest = {
        contractVersion: PROCESSOR_CONTRACT_VERSION,
        jobId: randomUUID(),
        task: { kind: 'session-name', outputVersion: 1 },
        prompt: buildNamingPrompt({ turns, projectName: session.projectName, current: session.alias ?? session.autoTitle, locale: ports.locale(), count }),
        outputSchema: NAMING_OUTPUT_JSON_SCHEMA,
        timeoutMs,
      };
      const outcome = await choice.processor.run(request, { parse: namingParse(session.projectName, count), signal });
      if (signal?.aborted) return { ok: false, code: 'cancelled' };
      if (outcome.status === 'done') return { ok: true, titles: outcome.output };
      return { ok: false, code: 'assist_failed', reason: outcome.status === 'failed' ? outcome.code : 'run_failed' };
    } finally {
      await rm(runnerDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function nameInBackground(session: ModuleSession): Promise<void> {
    const result = await name(session, 1, NAMING_BACKGROUND_TIMEOUT_MS);
    if (!result.ok && result.code === 'assist_no_account') return;
    const nowIso = ports.now().toISOString();
    if (result.ok && result.titles[0]) {
      // The user may have named it meanwhile: theirs stays, this is still kept for later.
      await ports.sessions.setAutoTitle(session.id, result.titles[0]);
      await edit((state) => ({ ...state, sessions: { ...state.sessions, [session.id]: { throughTurns: session.finishedTurns, at: nowIso, failures: 0, retryAt: null } } }));
      return;
    }
    await edit((state) => {
      const seen = state.sessions[session.id];
      const failures = (seen?.failures ?? 0) + 1;
      const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]!;
      return { ...state, sessions: { ...state.sessions, [session.id]: {
        throughTurns: seen?.throughTurns ?? 0, at: seen?.at ?? nowIso, failures, retryAt: new Date(ports.now().getTime() + wait).toISOString(),
      } } };
    });
  }

  async function work(): Promise<void> {
    const state = await store.load();
    if (!state.auto) return;
    const now = ports.now().getTime();
    const due = [...watched.values()].filter((session) => isDue(session, state, now))
      .sort((a, b) => timeOf(a.lastActivityAt) - timeOf(b.lastActivityAt));
    const next = due[0];
    if (!next) return;
    // What it is now, not what the last change said.
    const fresh = await ports.sessions.get(next.id);
    if (!fresh) {
      watched.delete(next.id);
      return;
    }
    watched.set(fresh.id, fresh);
    if (isDue(fresh, state, ports.now().getTime())) await nameInBackground(fresh);
  }

  const tick = (): Promise<void> => {
    ticking ??= work().catch((err: unknown) => console.error('[session-naming] run failed', err)).finally(() => { ticking = null; });
    return ticking;
  };

  return {
    start() {
      unsubscribe = ports.sessions.onChanged((sessionId, session) => {
        if (session) watched.set(sessionId, session);
        else watched.delete(sessionId);
      });
      void (async () => {
        const state = await store.load();
        if (!state.enabledAt) await edit((current) => ({ ...current, enabledAt: current.enabledAt ?? ports.now().toISOString() }));
        for (const session of await ports.sessions.list()) watched.set(session.id, session);
      })().catch((err: unknown) => console.error('[session-naming] start failed', err));
      timer = ports.schedule?.every({ id: 'session-naming.tick', everyMs: NAMING_TICK_MS, run: tick }) ?? null;
    },
    stop() {
      unsubscribe?.();
      timer?.stop();
      timer = null;
    },
    tick,
    async suggest(sessionId, signal) {
      const session = await ports.sessions.get(sessionId);
      if (!session) return { ok: false, code: 'not_found' };
      return name(session, SESSION_NAME_SUGGESTIONS, NAMING_SUGGEST_TIMEOUT_MS, signal);
    },
    async getSettings() {
      return { auto: (await store.load()).auto };
    },
    async updateSettings({ auto }) {
      const state = await edit((current) => ({ ...current, auto, enabledAt: auto && !current.auto ? ports.now().toISOString() : current.enabledAt }));
      return { auto: state.auto };
    },
  };
}
