import type { NotificationKind, PushLevel, PushTier } from './push.js';

// Which of four tiers each push event is in: the one place that says so
// (ADR 0125, docs/specs/native-push.md §4; ticket Q-T1362, 使用者：「通知
// 太頻繁」). The backend decides from it what to send (api/src/push/index.ts
// wants), the phone how to show it (the notice's `tier`: a sound or not,
// which Android channel), and the open app whether a toast pops.
// - needs_me: waits on the person — a sound.
// - done: something finished for them to look at when they like — shown
//   without a sound, one per conversation (a newer one replaces it).
// - fyi: never pushed; the app shows it where it belongs (主機狀態, the
//   delegation's card…).
// - silent: never pushed, nowhere else either.
// Every sender names its event; a new one is added here with its tier and
// the kind of wording a phone shows when it can't fetch the notice
// (NotificationKind). test/contract/push-tiers.test.ts pins the table.

export const PUSH_EVENTS = {
  // A conversation (api/src/notifications/index.ts).
  'session.approval': { tier: 'needs_me', kind: 'approval' },
  'session.stalled': { tier: 'needs_me', kind: 'stalled' },
  'session.finished': { tier: 'done', kind: 'finished' },
  // Tickets: a product ticket's question, stuck; done for you to check.
  'ledger.ask': { tier: 'needs_me', kind: 'attention' },
  'ledger.blocked': { tier: 'needs_me', kind: 'attention' },
  // A suggestion to keep or drop a ticket: only the person can press it.
  'ledger.suggest_keep': { tier: 'needs_me', kind: 'attention' },
  'ledger.suggest_withdraw': { tier: 'needs_me', kind: 'attention' },
  'ledger.done': { tier: 'done', kind: 'attention' },
  // On the way to dev and waiting: checks failed, a merge or deploy stuck (ADR 0122).
  'ledger.delivery_wait': { tier: 'needs_me', kind: 'attention' },
  // An app preview built and ready to try.
  'app_preview.ready': { tier: 'done', kind: 'attention' },
  // A delegation: to approve, stuck, failed (needs_me); delivered for you to accept (done); how it goes (fyi).
  'delegation.needs_you': { tier: 'needs_me', kind: 'attention' },
  'delegation.delivered': { tier: 'done', kind: 'attention' },
  'delegation.progress': { tier: 'fyi', kind: 'attention' },
  // A branch line that failed to start or hit a problem (needs_me); relaunched, a worktree kept (fyi).
  'fork.needs_you': { tier: 'needs_me', kind: 'attention' },
  'fork.progress': { tier: 'fyi', kind: 'attention' },
  // A usage limit (continuity): what needs the person (a screen it can't answer, a resume that failed, no account to switch to); everything it did by itself.
  'continuity.needs_you': { tier: 'needs_me', kind: 'limit' },
  'continuity.progress': { tier: 'fyi', kind: 'limit' },
  // Two conversations messaging each other stopped at their limit: the person decides.
  'session_mention.limit': { tier: 'needs_me', kind: 'attention' },
  // Another device added by a paired one: a security event, told on every device.
  'device.added': { tier: 'needs_me', kind: 'attention' },
  // The host's resources high or back to normal (主機狀態 shows them).
  'host_status.alert': { tier: 'fyi', kind: 'attention' },
  // A security update for software the host relies on (主機軟體 shows it).
  'host_maintenance.security': { tier: 'fyi', kind: 'attention' },
} as const satisfies Record<string, { tier: PushTier; kind: NotificationKind }>;

export type PushEvent = keyof typeof PUSH_EVENTS;

export function pushTier(event: PushEvent): PushTier {
  return PUSH_EVENTS[event].tier;
}

export function pushEventKind(event: PushEvent): NotificationKind {
  return PUSH_EVENTS[event].kind;
}

/**
 * The tiers each level of a device's preferences (contract/push.ts
 * PushLevel, kept as it was stored) takes: 'all' what needs the person and
 * what is done, 'needs_me' only what needs them, 'off' nothing. fyi and
 * silent are never pushed.
 */
export const PUSH_LEVEL_TIERS: Record<PushLevel, readonly PushTier[]> = {
  all: ['needs_me', 'done'],
  needs_me: ['needs_me'],
  off: [],
};

/** Whether a tier is ever pushed. */
export function isPushedTier(tier: PushTier): boolean {
  return tier === 'needs_me' || tier === 'done';
}
