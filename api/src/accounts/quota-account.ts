import { snapshotAccountId } from './ids.js';
import type { LaunchProfileSnapshot, ManagedSession } from '../records/types.js';
import { accountRuntimeFor } from '../runtimes/index.js';

/**
 * Which account-status entry (account-status/accounts.ts ids) holds
 * the quota of the CLI running in this session. A source's account (its
 * snapshot names the source and the account) holds its own; a native
 * launch runs the provider CLI's own default
 * account. A provider none of whose runtimes reports usage has no quota
 * source.
 */
export function quotaAccountIdFor(session: Pick<ManagedSession, 'provider' | 'runtimeId' | 'status'> & {
  launchProfile?: Pick<LaunchProfileSnapshot, 'provider' | 'source' | 'profileName'> | null;
}): string | null {
  const profile = session.launchProfile;
  if (!session.provider || session.status === 'dead' || !profile || profile.provider !== session.provider) return null;
  if (!accountRuntimeFor(session.provider)) return null;
  return snapshotAccountId(profile);
}
