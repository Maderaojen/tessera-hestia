// The one spelling of the ids an account is known by. Only accounts/
// makes them; clients treat them as opaque (ADR 0044 rule 5). Their format
// is what account-status.json, devices' saved account names and recorded
// launch snapshots already hold, so it never changes.

/** The source of each provider CLI's own default account. */
export const NATIVE_SOURCE = 'native';
export const NATIVE_ACCOUNT_NAME = 'default';

/**
 * An account's id: `<source>:<provider>:<name>`. Sessions name the account
 * holding their quota by it (runtimes/quota-account.ts), so both sides agree.
 */
export function accountIdFor(source: string, provider: string, name: string): string {
  return `${source}:${provider}:${name}`;
}

/**
 * The launch option id of a non-native source's account. The provider and
 * name are encoded so any name stays one path-safe token.
 */
export function launchProfileIdFor(source: string, provider: string, name: string): string {
  return `${source}:${Buffer.from(JSON.stringify([provider, name]), 'utf8').toString('base64url')}`;
}

/** The account a recorded launch ran as: its source's named account, or the CLI's default one. */
export function snapshotAccountId(profile: { source: string; provider: string; profileName?: string }): string | null {
  if (profile.source === NATIVE_SOURCE) return accountIdFor(NATIVE_SOURCE, profile.provider, NATIVE_ACCOUNT_NAME);
  return profile.profileName ? accountIdFor(profile.source, profile.provider, profile.profileName) : null;
}

/** The source part of an account id this backend made. */
export function sourceOfAccountId(id: string): string {
  return id.slice(0, Math.max(0, id.indexOf(':')));
}

/** The account a launch runs as, for clients that never parse its id (contract LaunchAccountFields). */
export function launchAccountFields(profile: { source: string; provider: string; profileName?: string }): { accountId?: string; accountName?: string } {
  const accountId = snapshotAccountId(profile);
  const accountName = profile.source === NATIVE_SOURCE ? NATIVE_ACCOUNT_NAME : profile.profileName;
  return { ...(accountId ? { accountId } : {}), ...(accountName ? { accountName } : {}) };
}
