import { stat } from 'node:fs/promises';
import type { AccountProfile, LaunchProfile } from './launch-profile.js';
import type { MoveInExit, MoveInStrategy, OutsideConversationRef, OutsideHome, OutsideIdentity, RuntimeDriver } from './types.js';
import type { TerminalCliConversation } from '../contract/terminal.js';

// What the per-CLI move-in strategies (claude-outside.ts, codex-outside.ts)
// share, and what their callers (external-tmux/, a terminal session's CLI
// becoming its conversation: terminal/cli-conversation.ts) pass them. A strategy only says what its CLI does; the move itself
// (external-tmux/adopt.ts) only calls the strategy.

function parts(version: string): number[] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? match.slice(1, 4).map(Number) : null;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** Whether `version` is within the verified range (inclusive); false when it can't be read. */
export function versionWithin(version: string | null, range: { from: string; through: string }): boolean {
  const v = version ? parts(version) : null;
  const from = parts(range.from);
  const through = parts(range.through);
  return !!v && !!from && !!through && compare(v, from) >= 0 && compare(v, through) <= 0;
}

/**
 * A sure answer from a CLI version the evidence wasn't verified on (or an
 * unknown one) becomes a candidate list with that answer first: the user
 * confirms instead of Hestia trusting it.
 */
export function trustedOnlyWithin(
  identity: OutsideIdentity & { version: string | null }, range: { from: string; through: string },
): OutsideIdentity & { version: string | null } {
  if (identity.status !== 'resolved' || versionWithin(identity.version, range)) return identity;
  return { status: 'candidates', candidates: [identity.conversation], reason: identity.version ? `unverified_version_${identity.version}` : 'unknown_version', version: identity.version };
}

/** The usual exit plan: the CLI's verified exit only at an idle, empty input box; else the user ends it. */
export function exitWhenReady(exit: Exclude<MoveInExit, { by: 'user' }>): Extract<MoveInStrategy, { kind: 'resume' }>['exitPlan'] {
  return (activity) => (activity === 'ready' ? exit : { by: 'user' });
}

/** The strategy of a CLI whose conversations can't be continued yet: a new session in its folder only. */
export function openHereOnly(reason: string): MoveInStrategy {
  return { kind: 'open_here_only', reason };
}

/** The launch options' homes this CLI may be running on: its native one and every source account's. */
export function homesFor(driver: RuntimeDriver, profiles: readonly LaunchProfile[]): OutsideHome[] {
  const homes: OutsideHome[] = [];
  for (const profile of profiles) {
    const runtimeId = profile.runtimeId ?? null;
    if (profile.provider !== driver.provider || (runtimeId && runtimeId !== driver.runtimeId)) continue;
    if (profile.source !== 'native') {
      if (!driver.accountHome) continue;
      const account = profile as AccountProfile;
      homes.push({ profileId: account.id, home: account.home, conversationRoot: account.conversationRoot });
    } else if (profile.runtimeId === driver.runtimeId) {
      const { home, conversationRoot } = driver.nativeLocations();
      homes.push({ profileId: profile.id, home, conversationRoot });
    }
  }
  return homes;
}

/** A conversation a pane's CLI may hold, as a picker shows it: its first message, its last, when it was written (contract/terminal.ts). */
export type DescribedConversation = TerminalCliConversation;

// Parsed whole only up to this size; beyond it a picker shows when it was last written.
const DESCRIBE_MAX_BYTES = 8 * 1024 * 1024;
const SNIPPET = 80;

function snippet(text: string | undefined): string | null {
  const flat = text?.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > SNIPPET ? `${flat.slice(0, SNIPPET - 1)}…` : flat;
}

/** What a picker shows of a candidate conversation (moving a tmux in, a terminal session's CLI becoming one). */
export async function describeConversation(driver: RuntimeDriver, ref: OutsideConversationRef): Promise<DescribedConversation> {
  const info = await stat(ref.file).catch(() => null);
  const base = { providerSessionId: ref.providerSessionId, title: null, lastUserMessage: null, updatedAt: info ? new Date(info.mtimeMs).toISOString() : null };
  if (!info || info.size > DESCRIBE_MAX_BYTES) return base;
  const users = (await driver.parseMessages(ref.file).catch(() => [])).filter((message) => message.role === 'user');
  return { ...base, title: snippet(users[0]?.text), lastUserMessage: users.length > 1 ? snippet(users.at(-1)?.text) : null };
}
