import type { AssistModelCatalog, AssistSettings } from '../contract/assist.js';
import type { ErrorCode } from '../contract/errors.js';
import type { LaunchOption } from '../contract/meta.js';

// Whether an account, model and effort can be used for AI assist, checked
// against what the account offers now. The one copy: the assist settings
// use it, and so do the recap settings until the recaps are removed.

/** Where the accounts and their models come from (assist/catalog.ts; tests pass their own). */
export type AssistCatalog = {
  listProfiles(): Promise<LaunchOption[]>;
  listModels(profileId: string, refresh: boolean): Promise<AssistModelCatalog>;
};

export type AssistRefusal = { ok: false; status: 400 | 502; code: ErrorCode; message: string; params?: Record<string, string> };
export type AssistResult<T> = { ok: true; value: T } | AssistRefusal;

export const refuseChoice = (status: AssistRefusal['status'], code: ErrorCode, message: string, params?: Record<string, string>): AssistRefusal => (
  { ok: false, status, code, message, ...(params ? { params } : {}) }
);

const PROFILE_GONE = 'this launch profile is not available for AI assist; refresh the profiles';

/** An account's models, or why they can't be listed. */
export async function modelsFor(catalog: AssistCatalog, profileId: string, refresh: boolean): Promise<AssistResult<AssistModelCatalog>> {
  const profile = (await catalog.listProfiles()).find((candidate) => candidate.id === profileId);
  if (!profile) return refuseChoice(400, 'launch_profile_unavailable', PROFILE_GONE);
  try {
    return { ok: true, value: await catalog.listModels(profileId, refresh) };
  } catch (error) {
    const reason = (error as Error).message;
    return refuseChoice(502, 'model_list_failed', `couldn't list ${profile.label}'s models: ${reason}`, { cli: profile.label, reason });
  }
}

/** null when the choice can be used (all three null is "none picked"). */
export async function checkChoice(catalog: AssistCatalog, choice: AssistSettings): Promise<AssistRefusal | null> {
  if (choice.profileId === null) return choice.model === null ? null : refuseChoice(400, 'invalid_request', 'a model needs an account (profileId)');
  if (!(await catalog.listProfiles()).some((profile) => profile.id === choice.profileId)) {
    return refuseChoice(400, 'launch_profile_unavailable', PROFILE_GONE);
  }
  if (choice.model === null) return choice.effort === null ? null : refuseChoice(400, 'invalid_request', 'an effort needs a model');
  const catalogOf = await modelsFor(catalog, choice.profileId, false);
  if (!catalogOf.ok) return catalogOf;
  const option = catalogOf.value.options.find((candidate) => candidate.id === choice.model);
  if (!option) return refuseChoice(400, 'model_unknown', `no model "${choice.model}" for this account`, { model: choice.model });
  if (choice.effort !== null && !option.efforts.includes(choice.effort)) {
    return refuseChoice(400, 'invalid_request', `${option.label} has no effort "${choice.effort}"`);
  }
  return null;
}
