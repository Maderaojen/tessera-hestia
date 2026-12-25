import { readFile } from 'node:fs/promises';
import { LAUNCH_PROFILES_PATH } from '../config.js';
import type { LaunchOption } from '../contract/meta.js';
import { quotaAccountIdFor } from '../accounts/quota-account.js';
import { runtimeDrivers } from '../runtimes/index.js';
import type { AccountProfile, LaunchProfile, NativeProfile } from '../runtimes/launch-profile.js';
import { launchAccountFields, NATIVE_SOURCE } from '../accounts/ids.js';
import { invalidateAccounts, listSourceAccounts } from '../accounts/registry.js';
import type { SourceAccount } from '../accounts/types.js';

// Native entries a version-1 launch-profiles.json always has. A runtime
// added later (Agy) is optional in the file and falls back to its default.
const REQUIRED_NATIVE_KEYS = ['claude', 'codex'] as const;

export const isNativeProfile = (profile: LaunchProfile): profile is NativeProfile => profile.source === NATIVE_SOURCE;

export type LaunchProfileCatalog = {
  profiles: LaunchProfile[]; discoveredAt: string;
  // The account sources that should have answered and couldn't (accounts/registry.ts).
  problems: { source: string; code: string }[];
  // Whether a source other than the native one works on this host.
  extraSourcesAvailable: boolean;
};
type NativeEntry = { executable: string; args: string[] };
// launch-profiles.json. A file written before account sources also has a
// section of discovered profiles from before account sources; it was
// never read back and is now left as it is.
type StoredConfig = {
  version: 1;
  native: Record<(typeof REQUIRED_NATIVE_KEYS)[number], NativeEntry> & Record<string, NativeEntry | undefined>;
};
const DEFAULTS: StoredConfig = {
  version: 1,
  native: Object.fromEntries(runtimeDrivers().map(({ nativeProfile }) => [
    nativeProfile.configKey, { executable: nativeProfile.defaultExecutable, args: [] },
  ])) as unknown as StoredConfig['native'],
};

const nativeLabel = (label: string | (() => string)) => (typeof label === 'function' ? label() : label);

export function nativeProfiles(config: StoredConfig = DEFAULTS): NativeProfile[] {
  return runtimeDrivers().map((driver) => {
    const { configKey, defaultExecutable } = driver.nativeProfile;
    const label = nativeLabel(driver.nativeProfile.label);
    const entry = config.native[configKey] ?? { executable: defaultExecutable, args: [] };
    return {
      id: `native:${configKey}`, provider: driver.provider, runtimeId: driver.runtimeId, label, source: 'native' as const,
      executable: entry.executable, args: [...entry.args],
    };
  });
}

function validStoredConfig(value: unknown): value is StoredConfig {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<StoredConfig>;
  if (v.version !== 1 || !v.native) return false;
  const validEntry = (entry: NativeEntry | undefined): boolean => typeof entry?.executable === 'string'
    && Array.isArray(entry.args) && entry.args.every((a) => typeof a === 'string');
  const native = v.native;
  return REQUIRED_NATIVE_KEYS.every((key) => validEntry(native[key]))
    && runtimeDrivers().every(({ nativeProfile: { configKey } }) => native[configKey] === undefined || validEntry(native[configKey]));
}

async function readConfig(): Promise<StoredConfig> {
  try {
    const parsed: unknown = JSON.parse(await readFile(LAUNCH_PROFILES_PATH, 'utf8'));
    if (!validStoredConfig(parsed)) return DEFAULTS;
    return { version: 1, native: { ...DEFAULTS.native, ...parsed.native } };
  } catch {
    return DEFAULTS;
  }
}

/** A source's launchable account as a launch option, labelled `<provider> · <its own name>`. */
export function accountProfileOf(account: SourceAccount): AccountProfile | null {
  if (account.source === NATIVE_SOURCE || !account.launchable || !account.runtimeId || !account.launchProfileId || !account.conversationRoot) return null;
  const driver = runtimeDrivers().find((candidate) => candidate.runtimeId === account.runtimeId);
  if (!driver) return null;
  return {
    id: account.launchProfileId, provider: driver.provider, runtimeId: driver.runtimeId, label: `${account.provider} · ${account.label ?? account.name}`,
    source: account.source, profileName: account.name, home: account.home, conversationRoot: account.conversationRoot, executable: account.executable ?? '',
  };
}

/**
 * The launch options: every runtime's native one (launch-profiles.json may
 * set its executable and args), then every source's launchable accounts.
 * The sources' reading is shared and cached (accounts/registry.ts).
 */
export async function getLaunchProfileCatalog(forceRefresh = false): Promise<LaunchProfileCatalog> {
  const [config, found] = await Promise.all([readConfig(), listSourceAccounts(forceRefresh)]);
  const profiles = found.accounts.map(accountProfileOf).filter((profile): profile is AccountProfile => profile !== null);
  return {
    profiles: [...nativeProfiles(config), ...profiles], discoveredAt: found.discoveredAt, problems: found.problems,
    extraSourcesAvailable: found.sources.some((source) => source.id !== NATIVE_SOURCE && source.available),
  };
}

function nativeLabelOf(profile: LaunchProfile): string | null {
  if (!isNativeProfile(profile)) return null;
  const driver = runtimeDrivers().find((candidate) => candidate.runtimeId === profile.runtimeId);
  return driver ? nativeLabel(driver.nativeProfile.label) : null;
}

/** A catalog profile as clients see it (contract LaunchOption): no executable, home or args. */
export function launchOptionOf(profile: LaunchProfile): LaunchOption {
  return {
    // The catalog is cached; a native profile's label is worded per answer.
    id: profile.id, provider: profile.provider, runtimeId: profile.runtimeId, label: nativeLabelOf(profile) ?? profile.label, source: profile.source,
    ...(!isNativeProfile(profile) ? { profileName: profile.profileName } : {}),
    quotaAccountId: quotaAccountIdFor({ provider: profile.provider, runtimeId: profile.runtimeId, status: 'ready', launchProfile: profile }),
    ...launchAccountFields(profile),
  };
}

export function __resetLaunchProfilesForTests(): void { invalidateAccounts(); }
