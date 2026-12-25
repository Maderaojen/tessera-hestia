import { withCliInput } from '../sync/sessionLock.js';
import { READ_BACK_CLOCK_SKEW_MS } from '../config.js';
import * as registry from '../registry/index.js';
import type { TranscriptAdapter } from '../providers/types.js';
import { resolvedBinding } from '../sync/binding.js';
import { activeTurnPhase } from '../records/types.js';
import { gateRunningConversation, sendUserMessage, stopReply, type GateCode, type RunningSession } from './messages.js';

// The app typing into a session's CLI on its own — a carry-on after a usage
// limit, a handoff's request, a delegation's brief, a branch line's first
// message — and reading back whether it arrived. Never typed over a prompt
// the CLI is waiting on: that is 'blocked', to be tried again later.
// `queued`: a reply was being written (or the CLI was on a turn of its
// own), so the CLI holds the message until it is over, as it does a
// message the composer sends mid-reply.

const BLOCKED = 'blocked';

export type AppSendOutcome =
  | { status: 'sent'; queued: boolean }
  | { status: 'blocked'; reason: 'startup_prompt_pending' | 'interaction_pending' | 'input_box_has_text' }
  /** `code`: the check that refused it (messages.ts Gate); `reason`, its message. */
  | { status: 'failed'; code: GateCode; reason: string };

/** Types `text` into the session's running CLI, with the app's own send's checks. */
export function appSend(sessionId: string, text: string): Promise<AppSendOutcome> {
  return withCliInput(sessionId, () => typeNow(sessionId, text));
}

async function typeNow(sessionId: string, text: string): Promise<AppSendOutcome> {
  const gate = await gateRunningConversation(await registry.getSession(sessionId), { startupPrompt: BLOCKED, interaction: BLOCKED });
  if (!gate.ok) {
    // Text typed in the terminal waits in the CLI's box: tried again later too.
    return gate.code === 'startup_prompt_pending' || gate.code === 'interaction_pending' || gate.code === 'input_box_has_text'
      ? { status: 'blocked', reason: gate.code }
      : { status: 'failed', code: gate.code, reason: gate.message };
  }
  const queued = activeTurnPhase(gate.session) === 'replying' || gate.session.backgroundTurn === true;
  await sendUserMessage(gate.session, gate.runtime, text);
  return { status: 'sent', queued };
}

/** Stops the reply under way, if the session's CLI is running one. */
export async function interruptReply(sessionId: string): Promise<void> {
  const session = await registry.getSession(sessionId);
  if (!session) throw new Error('session not found');
  if (!session.provider || !session.activeConversationId || session.status === 'dead') return;
  await stopReply(session as RunningSession);
}

/** Whether what was typed at `since` reached the CLI's transcript: whole, a part, not at all, or can't be told. */
export async function checkDelivered(sessionId: string, text: string, since: string): Promise<'exact' | 'partial' | 'missing' | 'unknown'> {
  const session = await registry.getSession(sessionId);
  const binding = session && resolvedBinding(session);
  if (!binding) return 'unknown';
  return deliveredIn(binding.adapter, binding.file, text, since);
}

/**
 * Whether `text`, typed at `since`, is in the transcript `file` as `adapter`
 * reads it: a user message, or one the CLI took into the turn going on
 * (TranscriptAdapter.parseFollowUps — Claude Code records a message typed
 * mid-turn only as a queued_command attachment; the delivery watch,
 * polling/index.ts, reads both too). Whole if any of them since is it, else a part
 * if one is; a message after it (the user's, another send) doesn't hide it.
 * 工單「同一個通知會送兩次」(2026-12-16): read from user messages alone, the
 * last one, a session's message passed on mid-turn was read back as missing
 * and typed again (Claude Code 2.1.346).
 */
export async function deliveredIn(adapter: TranscriptAdapter, file: string, text: string, since: string): Promise<'exact' | 'partial' | 'missing'> {
  // A message's recorded time can trail the send by the CLI's own delay,
  // never precede it by more than clock skew.
  const after = Date.parse(since) - READ_BACK_CLOCK_SKEW_MS;
  const [messages, followUps] = await Promise.all([adapter.parseMessages(file), adapter.parseFollowUps?.(file) ?? Promise.resolve([])]);
  const found = [...messages, ...followUps]
    .filter((message) => message.role === 'user' && message.ts && Date.parse(message.ts) >= after)
    .map((message) => compareDelivered(message.text, text));
  return found.includes('exact') ? 'exact' : found.includes('partial') ? 'partial' : 'missing';
}

// Whitespace says nothing about what arrived: a CLI may rewrap a long line.
const collapse = (text: string) => text.replace(/\s+/g, '');

/** What a CLI recorded against what was typed: whole, or only a part of it. */
export function compareDelivered(received: string, sent: string): 'exact' | 'partial' | 'missing' {
  const got = collapse(received);
  const want = collapse(sent);
  if (got === want || got.includes(want)) return 'exact';
  return got.length > 0 && want.includes(got) ? 'partial' : 'missing';
}
