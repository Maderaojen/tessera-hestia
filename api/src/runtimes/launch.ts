import type { PermissionMode, PermissionModeUnavailableReason } from '../contract/permissions.js';
import type { AccountCommand } from './types.js';
import type { AccountProfile, LaunchProfile, NativeProfile } from './launch-profile.js';
import type { LaunchProfileSnapshot } from '../records/types.js';
import { nativeLaunchArgs, type RuntimeDriver } from './types.js';
import { launchSettings, withLaunchSettings } from './launch-settings.js';
import { settingsByFile } from './launch-settings-file.js';

/**
 * What a launch should start: a fresh CLI session, an existing one by ID,
 * or a new one forked from an existing one (a branch line).
 */
export type LaunchIntent =
  | { kind: 'fresh'; name?: string }
  | { kind: 'resume'; providerSessionId: string }
  | { kind: 'fork'; fromProviderSessionId: string };

export type LaunchCommand = {
  argv: string[];
  // Pinned before launch only when the runtime supports it; null means the
  // session identity has to be observed after startup.
  providerSessionId: string | null;
};

function withEnv(env: Record<string, string>, argv: string[], unset: readonly string[] = []): string[] {
  const envArgs = [...unset.flatMap((key) => ['-u', key]), ...Object.entries(env).map(([key, value]) => `${key}=${value}`)];
  return envArgs.length > 0 ? ['env', ...envArgs, ...argv] : argv;
}

/** The launch permission modes a runtime can start in: cli_default, and each one it has verified flags for. */
export function supportedPermissionModes(driver: RuntimeDriver): PermissionMode[] {
  const modes: PermissionMode[] = ['cli_default'];
  for (const mode of ['auto', 'yolo'] as const) if (driver.permissionArgs?.(mode)) modes.push(mode);
  return modes;
}

/** Of the supported modes, those this host can't use now, and why. */
export function unavailablePermissionModes(driver: RuntimeDriver): Partial<Record<PermissionMode, PermissionModeUnavailableReason>> {
  const unavailable: Partial<Record<PermissionMode, PermissionModeUnavailableReason>> = {};
  for (const mode of ['auto', 'yolo'] as const) {
    const reason = driver.permissionArgs?.(mode) ? driver.permissionModeUnavailable?.(mode) ?? null : null;
    if (reason) unavailable[mode] = reason;
  }
  return unavailable;
}

/** The modes a launch can start in on this host now. */
export function usablePermissionModes(driver: RuntimeDriver): PermissionMode[] {
  const unavailable = unavailablePermissionModes(driver);
  return supportedPermissionModes(driver).filter((mode) => !unavailable[mode]);
}

/**
 * Why `profile` can't be launched in its permission mode, or null if it
 * can: the runtime has no flags for that mode, this host can't use it now,
 * or a native profile's own args already decide permissions (two would
 * contradict each other).
 */
export function permissionModeRefusal(
  driver: RuntimeDriver, profile: LaunchProfileSnapshot,
): 'permission_mode_unsupported' | 'permission_mode_unavailable' | 'permission_mode_conflict' | null {
  const mode = profile.permissionMode ?? 'cli_default';
  if (mode === 'cli_default') return null;
  if (!driver.permissionArgs?.(mode)) return 'permission_mode_unsupported';
  if (driver.permissionModeUnavailable?.(mode)) return 'permission_mode_unavailable';
  const conflicts = [...(driver.permissionConflicts?.always ?? []), ...(mode === 'yolo' ? driver.permissionConflicts?.yoloOnly ?? [] : [])];
  const own = profile.source === 'native' ? profile.args ?? [] : [];
  return own.some((arg) => conflicts.some((flag) => arg === flag || arg.startsWith(`${flag}=`))) ? 'permission_mode_conflict' : null;
}

/**
 * The single place that turns a runtime's own CLI arguments and a saved
 * launch profile into the command line typed into tmux. Every launch path
 * (fresh launch, app /clear relaunch, resume, fork) goes through here so profile
 * delegation, native args and runtime environment cannot drift apart.
 * A source's account runs through `account`, its source's command for it,
 * asked by the caller beforehand (accounts/registry.ts
 * snapshotAccountCommand) so this stays a pure function.
 * `sessionEnv` is added to every CLI's environment: the launch paths pass
 * the Hestia session's HEAVY_RUN_SESSION (host-load/tessera-queue.ts
 * heavyRunSessionEnv), so heavy-run and fleet record which session sent a
 * job; given by the caller so runtimes/ doesn't import host-load/.
 * Every launch path passes it; only tests leave it out.
 * Returns null for anything that cannot be launched safely.
 */
export function buildLaunchCommand(
  driver: RuntimeDriver,
  profile: LaunchProfileSnapshot,
  cwd: string,
  intent: LaunchIntent,
  account: AccountCommand | null = null,
  sessionEnv: Record<string, string> = {},
): LaunchCommand | null {
  if (profile.provider !== driver.provider || (profile.runtimeId ?? driver.runtimeId) !== driver.runtimeId) return null;
  let plan;
  try {
    plan = intent.kind === 'fresh'
      ? driver.buildLaunch(cwd, { name: intent.name })
      : intent.kind === 'resume'
        ? driver.buildResume?.(intent.providerSessionId, cwd, profile.attach ? { attach: profile.attach } : undefined)
        : driver.fork?.buildFork(intent.fromProviderSessionId, cwd);
  } catch {
    return null; // e.g. a resume or fork ID the runtime rejects
  }
  if (!plan) return null;
  if (permissionModeRefusal(driver, profile)) return null;
  const mode = profile.permissionMode ?? 'cli_default';
  const modeArgs = mode === 'cli_default' ? [] : driver.permissionArgs!(mode)!;
  // What modules add to its launches, in the same settings flag as the mode's own.
  // Passed as a file's path, so the line typed into the pane stays short.
  const permission = driver.settingsFlag
    ? settingsByFile(withLaunchSettings(modeArgs, driver.settingsFlag, launchSettings(driver.runtimeId), profile.source === 'native' ? profile.args ?? [] : []), driver.settingsFlag)
    : modeArgs;
  // After the CLI's own subcommand (`codex resume …`), before its options;
  // the update check is turned off on every launch (ADR 0030).
  const at = plan.argv.length > 1 && !plan.argv[1]!.startsWith('-') ? 2 : 1;
  const updateArgs = plan.omitUpdateCheckArgs ? [] : driver.updateCheckOff?.args ?? [];
  const runtimeArgs = [...plan.argv.slice(1, at), ...permission, ...updateArgs, ...plan.argv.slice(at)];
  const runtimeEnv = { ...runtimeLaunchEnv(driver), ...sessionEnv };
  if (profile.source === 'native' && profile.delegate.kind === 'native') {
    const env = { ...runtimeEnv, ...driver.nativeLaunchEnv?.(profile) };
    const argv = [profile.delegate.executable, ...nativeLaunchArgs(profile.args ?? [], runtimeArgs)];
    return { argv: withEnv(env, argv), providerSessionId: plan.providerSessionId };
  }
  if (profile.source !== 'native' && profile.delegate.kind === profile.source && account && account.argv.length > 0) {
    // The source's command sets up the account's own home/config for the
    // CLI it runs and passes the rest through.
    const argv = [...account.argv, ...runtimeArgs];
    return { argv: withEnv({ ...runtimeEnv, ...account.env }, argv, account.unsetEnv), providerSessionId: plan.providerSessionId };
  }
  return null;
}

/**
 * The environment every run of this runtime's CLI sets, native or as a
 * source's account, interactive or one of its subcommands: its launchEnv and what
 * turns off its own update check (ADR 0030).
 */
export function runtimeLaunchEnv(driver: Pick<RuntimeDriver, 'launchEnv' | 'updateCheckOff'>): Record<string, string> {
  return { ...driver.launchEnv, ...driver.updateCheckOff?.env };
}

/**
 * The environment a command the conversation's CLI would run sees, for
 * Hestia running one in its place (a `!` command, sync/sendTakers.ts):
 * `base` (the child env Hestia hands every CLI, programs/child-env.ts), with what
 * every run of the runtime sets (runtimeLaunchEnv), and the account's own:
 * a native one, the runtime's nativeLaunchEnv without the overrides a
 * native account never has (nativeUnsetEnv, as the CLI processor runs it);
 * a source's account, its command's env (`account`, asked by the caller
 * beforehand: accounts/registry.ts snapshotAccountCommand, so this stays a
 * pure function) and HOME set to the account's home, since a source runs
 * each account as a HOME of its own. No profile (a conversation from
 * before snapshots): the runtime's alone. Null when a source's account has
 * no command now: it can't be run as that account.
 */
export function shellEnvironment(
  driver: Pick<RuntimeDriver, 'launchEnv' | 'updateCheckOff' | 'nativeLaunchEnv' | 'accountStatus'> | undefined,
  profile: LaunchProfileSnapshot | null | undefined,
  account: AccountCommand | null,
  base: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv | null {
  const env: NodeJS.ProcessEnv = { ...base, ...(driver ? runtimeLaunchEnv(driver) : {}) };
  if (!profile) return env;
  if (profile.source === 'native') {
    Object.assign(env, driver?.nativeLaunchEnv?.(profile));
    for (const name of driver?.accountStatus?.nativeUnsetEnv ?? []) delete env[name];
    return env;
  }
  if (!account) return null;
  Object.assign(env, account.env);
  for (const name of account.unsetEnv) delete env[name];
  if (profile.home) env.HOME = profile.home;
  return env;
}

/**
 * Freeze a catalog profile into the private snapshot a conversation keeps,
 * with the permission mode it is launched in (cli_default is left out).
 */
export function snapshotLaunchProfile(driver: RuntimeDriver, profile: LaunchProfile, permissionMode: PermissionMode = 'cli_default'): LaunchProfileSnapshot {
  const mode = permissionMode === 'cli_default' ? {} : { permissionMode };
  if (profile.source !== 'native') {
    const account = profile as AccountProfile;
    return {
      ...mode,
      id: account.id,
      provider: account.provider,
      runtimeId: driver.runtimeId,
      source: account.source,
      profileName: account.profileName,
      home: account.home,
      conversationRoot: account.conversationRoot,
      delegate: { kind: account.source, executable: account.executable },
    };
  }
  const native = profile as NativeProfile;
  const { home, conversationRoot } = driver.nativeLocations();
  return {
    ...mode,
    id: native.id,
    provider: native.provider,
    runtimeId: driver.runtimeId,
    source: 'native',
    home,
    conversationRoot,
    args: [...native.args],
    delegate: { kind: 'native', executable: native.executable },
  };
}
