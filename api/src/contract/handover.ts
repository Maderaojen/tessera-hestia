// Which launch profile a start the system makes runs on (ADR 0107): the
// ledger's worktree-settings `handover` (a ticket carried on from the
// worktree line), ModuleHost.delegations.start and sessions.start. One
// format, read here: `auto` (Claude's account with the most left, the
// default), `auto:<provider>` (that CLI's account with the most left), or a
// launch profile's id as it is (account-status/limits.ts pickProfile).

/** The choice nobody set: Claude's account with the most left. */
export const HANDOVER_DEFAULT = 'auto';
/** The CLI plain `auto` picks among. */
export const HANDOVER_AUTO_PROVIDER = 'claude';
/** What a stored or asked-for choice may look like (worktree-settings `handover`). */
export const HANDOVER_CHOICE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

/** The choice for `provider`'s account with the most left: plain `auto` for Claude's. */
export function autoHandover(provider: string): string {
  return provider === HANDOVER_AUTO_PROVIDER ? HANDOVER_DEFAULT : `auto:${provider}`;
}

export type Handover = { kind: 'auto'; provider: string } | { kind: 'profile'; id: string };

/** A choice read: `auto` and `auto:<provider>` as the CLI to pick an account of, anything else a launch profile's id. */
export function parseHandover(choice: string): Handover {
  if (choice === HANDOVER_DEFAULT) return { kind: 'auto', provider: HANDOVER_AUTO_PROVIDER };
  if (choice.startsWith('auto:')) return { kind: 'auto', provider: choice.slice('auto:'.length) };
  return { kind: 'profile', id: choice };
}
