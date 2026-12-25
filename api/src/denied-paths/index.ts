import path from 'node:path';
import { createDeniedPaths, isDeniedByPath, type DeniedPaths, type FileIdentity } from '@maderaojen/fs-guard';
import { listSourceAccounts } from '../accounts/registry.js';
import { HOME, HOST_PATHS, maderaHome, STATE_DIR } from '../config.js';
import { hostPlatform } from '../host-platform/index.js';
import type { PrivateDataPath } from '../host-platform/types.js';

// What Hestia never reads, wherever it is asked to (the one list:
// docs/specs/host-file-reads.md §4.1): the host's files (the host-files
// extension), the project files and git view and the chat's file links
// (repo-paths.ts, session-files.ts) even when a project path happens to
// contain it, and where no delegation or branch line worktree is put
// (spawn/workspace.ts), since one there could never be read. The fence
// itself — folded comparison, realpaths, identities — is
// @maderaojen/fs-guard's; the list is this app's, in two tiers (§4.0):
// - always: this backend's own state and keys and the system's virtual
//   files; nothing ever unlocks them;
// - locked: the user's keys and logins, browsers, password managers and
//   the system's private data (the platform's share comes through its
//   seam, host-platform/ PrivateData); for now refused like the first, a
//   later server-checked unlock (plan step 4b) may open one file.
// An entry that doesn't exist (yet) is refused all the same.

export type DeniedTier = 'always' | 'locked';
export type DeniedEntry = { path: string; tier: DeniedTier };

/** What the list is made from: this host's by default (useDeniedPathsInput for tests). */
export type DeniedPathsInput = {
  home: string;
  stateDir: string;
  /** madera's settings folder (MADERA_HOME, else $XDG_CONFIG_HOME/madera, else ~/.config/madera). */
  maderaHome: string;
  /** The dialogue archive (HESTIA_DIALOGUE_ROOT). */
  dialogueRoot: string;
  /** The backend's working directory (its .env). */
  cwd: string;
  /** Codex's own home (CODEX_HOME, else ~/.codex). */
  codexHome: string;
  /** The homes of the accounts the backend knows (accounts/registry.ts). */
  accountHomes: readonly string[];
  /** The platform's private data (host-platform PrivateData), for `home`. */
  privateData: readonly PrivateDataPath[];
};

// Keys and logins under the home folder, both platforms (§4.1).
const HOME_FOLDERS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.config/gcloud', '.config/gh', '.config/op', '.password-store',
  // Agy's own browser: its profile's saved logins and cookies (Agy 1.5.8, macOS, 2026-11-22).
  '.gemini/antigravity-browser-profile',
];
const HOME_FILES = [
  '.docker/config.json', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.config/git/credentials', '.vault-token',
  '.terraform.d/credentials.tfrc.json', '.cargo/credentials', '.cargo/credentials.toml', '.gem/credentials', '.config/rclone/rclone.conf',
  // The CLIs' logins: Claude Code's on Linux (macOS keeps it in the keychain)
  // and its account file; Agy's token on Linux (named here as well as through
  // ACCOUNT_FILES: the accounts' homes are read in the background, empty at
  // first); the old Gemini CLI's, still on disk where it ran (ADR 0053).
  '.claude/.credentials.json', '.claude.json', '.gemini/antigravity-cli/antigravity-oauth-token', '.gemini/oauth_creds.json',
];
// The same login files in every account's home: Claude Code's, Codex's
// auth.json, the old Gemini CLI's, and Agy's token on Linux (macOS keeps it in
// the keychain; Agy 1.5.8, verified 2026-11-22 on pulsar).
const ACCOUNT_FILES = ['.credentials.json', '.claude.json', 'auth.json', 'oauth_creds.json', 'antigravity-cli/antigravity-oauth-token'];
// An Agy account of a source is a HOME of its own (runtimes/agy.ts accountHome):
// its token and its browser's logins sit under that home's `.gemini`, as
// under the user's own (HOME_FOLDERS, HOME_FILES).
const ACCOUNT_HOME_ENTRIES = ['.gemini/antigravity-cli/antigravity-oauth-token', '.gemini/antigravity-browser-profile'];

/** The list, from what it is made of: Hestia's own first, then the user's. */
export function buildDeniedList(input: DeniedPathsInput): DeniedEntry[] {
  const always = [input.stateDir, input.maderaHome];
  if (!always.some((folder) => input.dialogueRoot === folder || input.dialogueRoot.startsWith(`${folder}${path.sep}`))) always.push(input.dialogueRoot);
  always.push(path.resolve(input.cwd, '.env'));
  const locked = [
    ...HOME_FOLDERS.map((entry) => path.join(input.home, entry)),
    ...HOME_FILES.map((entry) => path.join(input.home, entry)),
    path.join(input.codexHome, 'auth.json'),
    ...input.accountHomes.flatMap((home) => [...ACCOUNT_FILES, ...ACCOUNT_HOME_ENTRIES].map((name) => path.join(home, name))),
  ];
  const entries: DeniedEntry[] = [
    ...always.map((entry) => ({ path: entry, tier: 'always' as const })),
    ...input.privateData.filter((entry) => entry.kind === 'system').map((entry) => ({ path: entry.path, tier: 'always' as const })),
    ...locked.map((entry) => ({ path: entry, tier: 'locked' as const })),
    ...input.privateData.filter((entry) => entry.kind === 'private').map((entry) => ({ path: entry.path, tier: 'locked' as const })),
  ];
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const absolute = path.resolve(entry.path);
    if (seen.has(absolute)) return false;
    seen.add(absolute);
    entry.path = absolute;
    return true;
  });
}

// The accounts' homes, as last read; read again in the background at most once a minute.
const ACCOUNT_HOMES_REFRESH_MS = 60_000;
let accountHomes: readonly string[] = [];
let accountHomesAt = Number.NEGATIVE_INFINITY;
let accountHomesReading: Promise<void> | null = null;

/** Reads the accounts' homes again (the list changes with them); never throws. */
export function refreshAccountHomes(): Promise<void> {
  accountHomesAt = Date.now();
  accountHomesReading ??= listSourceAccounts().then(
    (found) => { accountHomes = [...new Set(found.accounts.map((account) => account.home).filter((home) => path.isAbsolute(home)))]; },
    () => {},
  ).finally(() => { accountHomesReading = null; });
  return accountHomesReading;
}

let overrides: Partial<DeniedPathsInput> | null = null;

/** Tests: make the list from these instead of this host's (a temporary home, another platform's private data), or null. */
export function useDeniedPathsInput(input: Partial<DeniedPathsInput> | null): void {
  overrides = input;
}

function currentInput(): DeniedPathsInput {
  const home = overrides?.home ?? HOME;
  return {
    home,
    stateDir: overrides?.stateDir ?? STATE_DIR,
    maderaHome: overrides?.maderaHome ?? (overrides?.home ? path.join(home, '.config', 'madera') : maderaHome(process.env, HOME)),
    dialogueRoot: overrides?.dialogueRoot ?? HOST_PATHS.dialogueRoot,
    cwd: overrides?.cwd ?? process.cwd(),
    codexHome: overrides?.codexHome ?? (overrides?.home ? path.join(home, '.codex') : HOST_PATHS.providerHomes.codex),
    accountHomes: overrides?.accountHomes ?? accountHomes,
    privateData: overrides?.privateData ?? hostPlatform().privateData.paths(home),
  };
}

// Made again only when what it is made of changes (by reference: the
// overrides, the accounts' homes, the platform, the working directory).
let built: { refs: readonly unknown[]; entries: DeniedEntry[] } | null = null;

/** The whole list, both tiers. */
export function deniedEntries(): DeniedEntry[] {
  if (!overrides?.accountHomes && Date.now() - accountHomesAt >= ACCOUNT_HOMES_REFRESH_MS) void refreshAccountHomes();
  const refs = [overrides, accountHomes, hostPlatform(), process.cwd()];
  if (!built || built.refs.some((ref, index) => ref !== refs[index])) built = { refs, entries: buildDeniedList(currentInput()) };
  return built.entries;
}

export function deniedPaths(): string[] {
  return deniedEntries().map((entry) => entry.path);
}

/** Both tiers: what the older endpoints' fence (fs-guard resolveInsideRoot) refuses. */
export const denied: DeniedPaths = createDeniedPaths(deniedPaths);
/** The tier nothing unlocks. */
export const alwaysDenied: DeniedPaths = createDeniedPaths(() => deniedEntries().filter((entry) => entry.tier === 'always').map((entry) => entry.path));

/** Whether `target` is one of them or under one, as written (folded; symlinks aren't followed). */
export function isDeniedPath(target: string): boolean {
  return denied.isDenied(target);
}

/**
 * Which tier refuses `target`, or null: as written, by the entries'
 * realpaths, and — when `real` (its realpath) is given — by identity, the
 * path and each folder it is in (macOS firmlinks, bind mounts, a hard
 * link to a denied file).
 */
export async function deniedTier(target: string, real?: string): Promise<DeniedTier | null> {
  const hit = async (list: DeniedPaths) => (await isDeniedByPath(list, target)) || (real !== undefined && ((await isDeniedByPath(list, real)) || (await list.isDeniedByIdentity(real))));
  if (!(await hit(denied))) return null;
  return (await hit(alwaysDenied)) ? 'always' : 'locked';
}

/** Which tier an open file's identity is denied in, or null (a hard link to a denied file). */
export async function deniedIdentityTier(identity: FileIdentity): Promise<DeniedTier | null> {
  if (!(await denied.isDeniedIdentity(identity))) return null;
  return (await alwaysDenied.isDeniedIdentity(identity)) ? 'always' : 'locked';
}
