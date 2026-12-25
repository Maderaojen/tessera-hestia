import { createHash } from 'node:crypto';
import { MISSING_GIVE_UP_MS, OWN_SEND_SLACK_MS } from '../../contract/send-stages.js';
import { SESSION_MESSAGE_LIMITS, type SessionMentionMode } from '../../contract/sessionMention.js';
import { hestiaNoticeText } from '../../contract/hestiaNotice.js';
import { prompt } from '../../i18n/index.js';
import { oneAtATime } from '../../contract/oneAtATime.js';

// What the extension does, apart from where it keeps things and how it
// reaches a CLI (the deps; index.ts gives the real ones, tests their own):
// the words an `@` adds to a message, and the messages one session passes
// another — queued, typed into the other's CLI once that is idle (never
// interrupting it: sessions/readyToBeTold.ts, the delegation outbox's rule),
// read back, typed again once if they didn't arrive, and stopped when two
// sessions go back and forth too often (SESSION_MESSAGE_LIMITS). A message
// is a file the line typed in points at: several lines typed into a CLI
// would be taken as several sends.
//
// Hestia's own words (`relay`, ModuleHost.sessions.relay, ADR 0107): the
// same queue, from no session (`from` 'hestia'), not counted in any
// exchange, the one line typed as given (the asker wraps it as a
// hestiaNotice), tagged by the asker. How each ends is told (`settled`):
// typed in and read back, or dropped — the session gone, never arrived,
// or (`endedAfterMs`) its CLI ended and stayed so that long.
//
// Sent again, counted once (ADR 0123, 工單 Q-T1366: 「傳話、送訊息、開 agent
// 重送只算一次」): the same text from the same session to the same one
// within SESSION_MESSAGE_LIMITS.repeatWithinMs — `agent tell` run again
// after it timed out — is the message sent already (`already`, its id): no
// second file, not typed twice, not counted twice (`recent`, by a hash of
// the three). Hestia's own word with the same tag and line still queued,
// the same. A session's message that is dropped (`relay_dropped`: the
// session gone, or never arrived) is said to the session that sent it, as
// Hestia's (`session.undelivered`), and logged with the code: not lost
// without a word.

export type MentionedSession = { id: string; name: string; project: string };

export type QueuedMessage = {
  id: string;
  from: string;
  to: string;
  /** The file the message is in; the line typed in names it. */
  file: string;
  /** The line typed into the other CLI. */
  line: string;
  createdAt: string;
  sentAt: string | null;
  attempts: number;
  /** Hestia's own (from 'hestia', 2026-12-12): the asker's tag, and how long its CLI may stay ended before it is dropped. */
  tag?: string;
  endedAfterMs?: number;
  /** Since when its CLI has been seen ended (Hestia's own with endedAfterMs). */
  endedSince?: string | null;
};

/** Who Hestia's own words are from (QueuedMessage.from). */
export const FROM_HESTIA = 'hestia';

/** How one of Hestia's own words ended (ModuleRelaySettled). */
export type RelaySettled = { id: string; tag: string; to: string; outcome: 'delivered' } | { id: string; tag: string; to: string; outcome: 'dropped'; reason: 'gone' | 'ended' | 'not_delivered' };

/** Two sessions' exchange: how many messages since it started afresh, and the last one's time. */
export type Exchange = { count: number; lastAt: string; stopped?: boolean };

/** A session's message sent lately (ADR 0123): the hash of from, to and text, its id, when. */
export type RecentMessage = { key: string; id: string; at: string };

export type RelayState = { messages: QueuedMessage[]; exchanges: Record<string, Exchange>; recent?: RecentMessage[] };

/** The fixed code a dropped message is logged and told with. */
export const RELAY_DROPPED = 'relay_dropped';

export const emptyRelayState = (): RelayState => ({ messages: [], exchanges: {} });

export type SessionMentionDeps = {
  now(): Date;
  newId(): string;
  /** The command's name on this install (hestia-dev for dev). */
  command: string;
  load(): Promise<RelayState>;
  save(state: RelayState): Promise<void>;
  session(id: string): Promise<MentionedSession | null>;
  /** Writes the message's file; answers its path. */
  writeMessage(id: string, body: string): Promise<string>;
  /** Whether its CLI can be told something now (ModuleHost sessions.readyForInput); null when the session is gone. */
  ready(id: string, now: Date): Promise<boolean | null>;
  send(id: string, text: string): Promise<{ status: string }>;
  delivered(id: string, text: string, since: string): Promise<'exact' | 'partial' | 'missing' | 'unknown'>;
  /** Tells the user two sessions were stopped. */
  notifyLimit(a: MentionedSession, b: MentionedSession): void;
  /** Whether its CLI runs (or is being started); null when the session is gone (ModuleHost.sessions.cliRunning; absent: taken as running). */
  running?(id: string): Promise<boolean | null>;
  /** How one of Hestia's own words ended. */
  settled?(settled: RelaySettled): void;
};

export class RelayError extends Error {
  constructor(readonly code: 'relay_target_not_found' | 'relay_same_session' | 'relay_too_long' | 'relay_limit', message: string, readonly params: Record<string, string> = {}) {
    super(message);
  }
}

const MAX_ATTEMPTS = 2;
const ROUNDS = SESSION_MESSAGE_LIMITS.perExchange / 2;

export const exchangeKey = (a: string, b: string) => [a, b].sort().join(':');

const messageKey = (from: string, to: string, text: string) => createHash('sha256').update(`${from}\n${to}\n${text}`).digest('hex').slice(0, 32);

export function createSessionMention(deps: SessionMentionDeps) {
  // One step at a time: a send and an advance never interleave on the file.
  const serial = oneAtATime();

  async function both(from: string, to: string): Promise<[MentionedSession, MentionedSession]> {
    if (from === to) throw new RelayError('relay_same_session', 'a session cannot message itself');
    const [sender, target] = await Promise.all([deps.session(from), deps.session(to)]);
    if (!sender || !target) throw new RelayError('relay_target_not_found', 'no such session');
    return [sender, target];
  }

  /** What an `@` adds after its card's reference; `tell` starts the two's exchange afresh. */
  function mention(input: { from: string; to: string; mode: SessionMentionMode }): Promise<string> {
    return serial(async () => {
      const [, target] = await both(input.from, input.to);
      const values = { name: target.name, project: target.project, id: target.id };
      if (input.mode === 'look') return prompt('sessionMention.mention.look', { ...values, command: `${deps.command} agent read ${target.id} --last 3` });
      const state = await deps.load();
      delete state.exchanges[exchangeKey(input.from, input.to)];
      await deps.save(state);
      return prompt('sessionMention.mention.tell', { ...values, command: `${deps.command} agent tell ${target.id} --text "…"` });
    });
  }

  /** Queues a message for `to`'s CLI (the same one sent again: `already`, its id); throws RelayError when it can't go. */
  function queue(input: { from: string; to: string; text: string }): Promise<{ id: string; already?: true }> {
    return serial(async () => {
      const text = input.text.trim();
      if (text.length > SESSION_MESSAGE_LIMITS.maxChars) throw new RelayError('relay_too_long', 'the message is too long', { limit: String(SESSION_MESSAGE_LIMITS.maxChars) });
      const [sender, target] = await both(input.from, input.to);
      const state = await deps.load();
      const now = deps.now();
      const sentKey = messageKey(sender.id, target.id, text);
      const recent = (state.recent ?? []).filter((one) => now.getTime() - Date.parse(one.at) < SESSION_MESSAGE_LIMITS.repeatWithinMs);
      const again = recent.find((one) => one.key === sentKey);
      if (again) return { id: again.id, already: true as const };
      const key = exchangeKey(sender.id, target.id);
      const exchange = state.exchanges[key];
      const fresh = !exchange || now.getTime() - Date.parse(exchange.lastAt) > SESSION_MESSAGE_LIMITS.exchangeQuietMs;
      const count = fresh ? 0 : exchange.count;
      if (count >= SESSION_MESSAGE_LIMITS.perExchange) {
        if (!exchange?.stopped) {
          state.exchanges[key] = { ...exchange!, stopped: true };
          await deps.save(state);
          deps.notifyLimit(sender, target);
        }
        throw new RelayError('relay_limit', prompt('sessionMention.message.limit', { a: sender.name, b: target.name, rounds: ROUNDS }), { limit: String(ROUNDS) });
      }
      const id = deps.newId();
      const at = now.toISOString();
      const body = [
        prompt('sessionMention.file.heading', { name: sender.name }),
        '',
        prompt('sessionMention.file.intro', { name: sender.name, project: sender.project, id: sender.id, at }),
        '',
        prompt('sessionMention.file.reply', { command: `${deps.command} agent tell ${sender.id} --text "…"`, rounds: ROUNDS }),
        '',
        prompt('sessionMention.file.message'),
        '',
        text,
        '',
      ].join('\n');
      const file = await deps.writeMessage(id, body);
      // Tagged as passed on by Hestia (contract/hestiaNotice.ts): the chat shows it as such, not as the user's words.
      const line = hestiaNoticeText({ kind: 'session.message', name: sender.name }, prompt('sessionMention.message.incoming', { name: sender.name, id: sender.id, file }));
      state.messages.push({ id, from: sender.id, to: target.id, file, line, createdAt: at, sentAt: null, attempts: 0 });
      state.exchanges[key] = { count: count + 1, lastAt: at };
      state.recent = [...recent, { key: sentKey, id, at }];
      await deps.save(state);
      return { id };
    });
  }

  /** Queues Hestia's own one line for `to`'s CLI, tagged by the asker (the same still queued: `already`, its id); throws RelayError when the session isn't there. */
  function relay(input: { to: string; text: string; tag: string; endedAfterMs?: number }): Promise<{ id: string; already?: true }> {
    return serial(async () => {
      const target = await deps.session(input.to);
      if (!target) throw new RelayError('relay_target_not_found', 'no such session');
      const state = await deps.load();
      // One line: several typed into a CLI would be taken as several sends.
      const line = input.text.replace(/\s*\n\s*/g, ' ').trim();
      const queued = state.messages.find((one) => one.from === FROM_HESTIA && one.to === target.id && one.tag === input.tag && one.line === line);
      if (queued) return { id: queued.id, already: true as const };
      const id = deps.newId();
      state.messages.push({
        id, from: FROM_HESTIA, to: target.id, file: '', line, createdAt: deps.now().toISOString(), sentAt: null, attempts: 0, tag: input.tag,
        ...(input.endedAfterMs !== undefined ? { endedAfterMs: input.endedAfterMs, endedSince: null } : {}),
      });
      await deps.save(state);
      return { id };
    });
  }

  /** Moves the first message for each session one step: typed in when its CLI is ready, then read back. */
  function advance(): Promise<void> {
    return serial(async () => {
      const state = await deps.load();
      if (state.messages.length === 0) return;
      const now = deps.now();
      let changed = false;
      const settled: RelaySettled[] = [];
      const undelivered: { message: QueuedMessage; reason: 'gone' | 'not_delivered' }[] = [];
      const drop = (message: QueuedMessage, why: string, reason: 'gone' | 'ended' | 'not_delivered') => {
        state.messages = state.messages.filter((other) => other !== message);
        changed = true;
        console.warn(`[session-mention] ${RELAY_DROPPED}: message ${message.id} from ${message.from} for ${message.to} dropped (${reason}): ${why}`);
        if (message.tag !== undefined) settled.push({ id: message.id, tag: message.tag, to: message.to, outcome: 'dropped', reason });
        else if (message.from !== FROM_HESTIA && reason !== 'ended') undelivered.push({ message, reason });
      };
      const firsts = new Map<string, QueuedMessage>();
      for (const message of state.messages) if (!firsts.has(message.to)) firsts.set(message.to, message);
      for (const message of firsts.values()) {
        const ready = await deps.ready(message.to, now);
        if (ready === null) {
          for (const queued of state.messages.filter((other) => other.to === message.to)) drop(queued, 'the session is gone', 'gone');
          continue;
        }
        // Hestia's own that may not wait for a CLI to run again: dropped once it stayed ended so long.
        if (message.endedAfterMs !== undefined && !message.sentAt && !ready && deps.running) {
          const running = await deps.running(message.to);
          if (running === false) {
            message.endedSince ??= now.toISOString();
            changed = true;
            if (now.getTime() - Date.parse(message.endedSince) >= message.endedAfterMs) drop(message, 'its CLI has ended', 'ended');
            continue;
          }
          if (message.endedSince) {
            message.endedSince = null;
            changed = true;
          }
        }
        if (message.sentAt) {
          const since = now.getTime() - Date.parse(message.sentAt);
          if (since < OWN_SEND_SLACK_MS) continue;
          const arrived = await deps.delivered(message.to, message.line, message.sentAt);
          if (arrived === 'exact' || arrived === 'unknown') {
            state.messages = state.messages.filter((other) => other !== message);
            changed = true;
            if (message.tag !== undefined) settled.push({ id: message.id, tag: message.tag, to: message.to, outcome: 'delivered' });
          } else if (arrived === 'missing' && since <= MISSING_GIVE_UP_MS) {
            continue;
          } else if (message.attempts >= MAX_ATTEMPTS) {
            drop(message, 'not delivered', 'not_delivered');
          } else {
            message.sentAt = null;
            changed = true;
          }
          continue;
        }
        if (!ready) continue;
        const outcome = await deps.send(message.to, message.line);
        if (outcome.status !== 'sent') continue;
        message.sentAt = now.toISOString();
        message.attempts += 1;
        changed = true;
      }
      // A session's message dropped: said to the one that sent it, if it is still there (Hestia's own, never told back).
      for (const { message, reason } of undelivered) {
        if ((await deps.ready(message.from, now)) === null) continue;
        const target = await deps.session(message.to);
        const name = target?.name ?? message.to;
        const line = hestiaNoticeText(
          { kind: 'session.undelivered', name, code: RELAY_DROPPED, reason },
          prompt(reason === 'gone' ? 'sessionMention.message.undeliveredGone' : 'sessionMention.message.undelivered', { name, id: message.to, file: message.file, code: RELAY_DROPPED }),
        );
        state.messages.push({ id: deps.newId(), from: FROM_HESTIA, to: message.from, file: '', line, createdAt: now.toISOString(), sentAt: null, attempts: 0 });
      }
      if (changed) await deps.save(state);
      // Told once saved: a restart before then tries it again rather than losing it.
      for (const one of settled) deps.settled?.(one);
    });
  }

  return { mention, queue, relay, advance };
}

export type SessionMention = ReturnType<typeof createSessionMention>;
