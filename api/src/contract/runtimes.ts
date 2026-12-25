import type { PermissionMode, PermissionModeUnavailableReason } from './permissions.js';

// The CLIs the API can drive, as both sides name them. The API's runtime
// drivers (api/src/runtimes/) are what actually decides a runtime's label
// and capabilities, and GET /api/meta reports them; the web app reads that.
// The table below is what this contract version knows, for the drivers to
// declare their labels from and for a frontend facing a backend without
// /meta (see docs/reference/api-contract-v1.md).

/** The product a CLI belongs to (whose accounts, quota and conversations). */
export const PROVIDERS = ['claude', 'codex', 'gemini'] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * The executable and transcript implementation behind a provider.
 * 'legacy-unknown' marks records written before runtimes existed.
 */
export const RUNTIME_IDS = ['claude-code', 'codex-cli', 'agy', 'legacy-unknown'] as const;
export type RuntimeId = (typeof RUNTIME_IDS)[number];

/** A runtime the API has a driver for (every id but 'legacy-unknown'). */
export type DrivenRuntimeId = Exclude<RuntimeId, 'legacy-unknown'>;

/** The name each runtime is shown under, as of this contract version. */
export const RUNTIME_LABELS: Record<DrivenRuntimeId, string> = {
  'claude-code': 'Claude Code',
  'codex-cli': 'Codex CLI',
  agy: 'Gemini · Agy',
};

/** A runtime's short name where it stands beside an account (a quota badge, a limit card): its provider's, unless it has one of its own. */
export const RUNTIME_SHORT_LABELS: Record<DrivenRuntimeId, string> = {
  'claude-code': 'Claude',
  'codex-cli': 'Codex',
  agy: 'Agy',
};

/** The provider each runtime belongs to (whose accounts and pictures it shares). */
export const RUNTIME_PROVIDERS: Record<DrivenRuntimeId, Provider> = {
  'claude-code': 'claude',
  'codex-cli': 'codex',
  agy: 'gemini',
};

/** The runtime a provider's own (default) account runs: Gemini's is Agy. */
export const PROVIDER_DEFAULT_RUNTIME: Record<Provider, DrivenRuntimeId> = {
  claude: 'claude-code',
  codex: 'codex-cli',
  gemini: 'agy',
};

/**
 * Providers the app may support later, with no runtime yet. Known here so
 * every side names them the same way (an account report or a record that
 * carries one); none of them is a Provider until it has a driver.
 */
export const PLANNED_PROVIDERS = ['copilot'] as const;
export type PlannedProvider = (typeof PLANNED_PROVIDERS)[number];

/** The name each provider (and planned provider) is shown under. */
export const PROVIDER_LABELS: Record<Provider | PlannedProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  copilot: 'Copilot',
};

/** The runtime a limit rule belongs to, from its id ('codex-cli/…'); null when it names none this contract knows. */
export function ruleRuntime(ruleId: string): DrivenRuntimeId | null {
  const id = ruleId.split('/', 1)[0];
  return id && id in RUNTIME_SHORT_LABELS ? (id as DrivenRuntimeId) : null;
}

/**
 * What the app can do with a runtime, as its driver declares it:
 * - resume: reopen a recorded conversation in place (recover a dead tmux,
 *   switch back to an earlier conversation);
 * - clear: exit and relaunch it in the same tmux (/clear), version-verified;
 * - interrupt: stop an in-flight reply with a verified key;
 * - startup_prompt: recognize its start-up prompt so the app can answer it;
 * - quota: read its accounts' usage;
 * - account_homes: launch it as an account kept in a home of its own
 *   (an account source's, e.g. Janus's);
 * - janus: the same, for apps older than account_homes (until contract v2);
 * - subagents: list the subagents a conversation delegated to;
 * - model_switch: list the models it can use and switch a running one
 *   (contract/models.ts);
 * - limit_hit: recognize that it stopped on a usage limit, so the app can
 *   carry it on once the limit resets (contract/continuity.ts);
 * - launch_name: take the `name` of POST /sessions/:id/launch as its own
 *   conversation name (Claude Code's `-n`, shown in its prompt box and its
 *   /resume list); a runtime without it ignores the name.
 * - relocate_conversations: its conversations and memory, kept by folder,
 *   follow a folder moved or renamed in Hestia (folder-move,
 *   contract/folderMove.ts); without it there is nothing of the CLI's to
 *   move (Codex keeps them by date).
 * A client must treat an unknown capability string as absent.
 */
export const RUNTIME_CAPABILITIES = ['resume', 'clear', 'interrupt', 'startup_prompt', 'quota', 'account_homes', 'janus', 'subagents', 'model_switch', 'limit_hit', 'launch_name', 'relocate_conversations'] as const;
export type RuntimeCapability = (typeof RUNTIME_CAPABILITIES)[number];

export type RuntimeMeta = {
  id: RuntimeId;
  provider: Provider;
  label: string;
  capabilities: RuntimeCapability[];
  // The launch permission modes it supports (contract/permissions.ts),
  // cli_default always among them. Absent from a backend without
  // `permission_modes`.
  permissionModes?: PermissionMode[];
  // Of those, the ones that can't be used on this host now, and why.
  permissionModesUnavailable?: Partial<Record<PermissionMode, PermissionModeUnavailableReason>>;
};

export function isRuntimeId(value: unknown): value is RuntimeId {
  return typeof value === 'string' && (RUNTIME_IDS as readonly string[]).includes(value);
}
