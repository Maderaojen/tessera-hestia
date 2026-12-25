// Managing the AI accounts on this host:
// list them, add one to a source that can add accounts, log one in.
// Optional and removable as a whole: it comes in as a built-in module
// (api/src/extensions/provider-management/), with its routes under
// /api/providers, and GET /meta lists PROVIDER_MANAGEMENT_CAPABILITY while
// it is there (on unless HESTIA_PROVIDER_MANAGEMENT=0).

export const PROVIDER_MANAGEMENT_MODULE_ID = 'provider-management';
export const PROVIDER_MANAGEMENT_CAPABILITY = 'provider_management';
export type ProviderManagementCapability = typeof PROVIDER_MANAGEMENT_CAPABILITY;

/** A new account's name and command (the CLI to run): letters, digits, `.`, `_`, `-`, starting with a letter or digit, at most PROFILE_NAME_MAX. */
export const PROFILE_NAME_MAX = 80;
export const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
/** How long a new account's label may be. */
export const PROFILE_LABEL_MAX = 80;

/** One account. Profiles exist independently of quota reads. */
export type ProviderProfile = {
  id: string;
  accountId: string;
  launchProfileId: string | null;
  provider: string;
  name: string;
  label: string;
  // 'native': the CLI's own default account; else the opaque id of the
  // account source that has it.
  source: 'native' | (string & {});
  command: string;
  installed: boolean;
  ready: boolean;
  commandReady: boolean;
  login: 'code' | 'device' | null;
};
export type ProviderCatalog = {
  // For apps older than multiAccount (contract v1): the same, in the
  // words of the time. Kept until contract v2.
  janus: { state: 'missing' | 'compatible' | 'upgrade_required' | 'unavailable'; version: string | null; canInstall: boolean };
  // Whether accounts can be added (a source that can add them is there):
  // unavailable — none, or it can't be reached; available — it can be
  // enabled (canEnable: by POST /providers/install); ready; needs_update.
  // Absent from a backend older than it.
  multiAccount?: { state: 'unavailable' | 'available' | 'ready' | 'needs_update'; canEnable: boolean };
  providers: { id: string; label: string; installed: boolean; canCreate: boolean }[];
  profiles: ProviderProfile[];
};
export type CreateProviderProfile = { provider: string; name: string; label: string; command: string };
export type ProviderDeviceLogin = {
  id: string;
  state: 'starting' | 'awaiting_browser' | 'succeeded' | 'failed';
  url: string | null;
  code: string | null;
};
