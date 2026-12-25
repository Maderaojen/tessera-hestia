import type { LaunchOption } from './meta.js';
import type { ModelCatalog } from './models.js';

// AI assist:
// the one account, model and effort every LLM helper of Hestia's runs on —
// the conversation recaps, an add-on module's jobs, naming sessions and ⌘K's
// AI search. Capability `assist`.

/** GET /assist/settings; PUT takes any of these. */
export type AssistSettings = {
  // The launch profile (account), from GET /assist/profiles.
  profileId: string | null;
  model: string | null;
  // Only for a model with efforts (GET /assist/models).
  effort: string | null;
};

/** GET /assist/profiles: the accounts a helper can run on (Codex and Claude Code only). */
export type AssistProfilesResponse = { profiles: LaunchOption[] };

/** GET /assist/models?profileId=: the account's models, without `current`. */
export type AssistModelCatalog = Omit<ModelCatalog, 'current'>;
