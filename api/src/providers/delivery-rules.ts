import { DELIVERY_ECHO_TIMEOUT_MS } from '../config.js';
import { isBangCommand } from '../contract/sessions.js';
import type { DeliveryRules, TranscriptAdapter } from './types.js';

// Each CLI's delivery rules (TranscriptAdapter.delivery), and the two
// decisions made from them. Nothing else about delivery differs between
// CLIs: what is evidence and when a send is overdue is sync/delivery.ts's,
// the same for all.

/** A CLI whose transcript records `!` commands like any message (Claude Code, Codex). */
export const RECORDED_BANG_DELIVERY: DeliveryRules = { bangUnrecorded: false, graceMs: DELIVERY_ECHO_TIMEOUT_MS };

/** A CLI that runs `!` commands in the terminal and records nothing of them (Agy 1.5.23). */
export const UNRECORDED_BANG_DELIVERY: DeliveryRules = { bangUnrecorded: true, graceMs: DELIVERY_ECHO_TIMEOUT_MS };

/** The rules of a CLI's adapter (or runtime driver); the usual ones when it has none, or there is no CLI known. */
export function deliveryRulesOf(adapter: Pick<TranscriptAdapter, 'delivery'> | null | undefined): DeliveryRules {
  return adapter?.delivery ?? RECORDED_BANG_DELIVERY;
}

const isSlash = (text: string) => text.trim().startsWith('/');

/**
 * Whether a send is tracked until the transcript shows it: not an empty one,
 * nor a `/` command (it never becomes a user message, msg.ts isWrapper), nor
 * a `!` command the CLI doesn't record.
 */
export function tracksSend(rules: DeliveryRules, text: string): boolean {
  return !!text.trim() && !isSlash(text) && !(rules.bangUnrecorded && isBangCommand(text));
}

/**
 * Whether a send is one the CLI may run itself without starting a turn or
 * writing a reply: a `/` command, or a `!` command it doesn't record. The
 * turn waiting on it settles at the input box (polling/replying-turn.ts localCommandAtInputBox).
 */
export function runsLocally(rules: DeliveryRules, text: string): boolean {
  return isSlash(text) || (rules.bangUnrecorded && isBangCommand(text));
}
