import { assistCatalog } from '../assist/catalog.js';
import { checkChoice, modelsFor } from '../assist/choice.js';
import { assistStore } from '../assist/settings.js';
import { accountLimit, cliProcessorProfile } from '../processors/cli/profiles.js';
import { createCliProcessor } from '../processors/cli/processor.js';
import type { ModuleHost } from './types.js';

// The AI-assist account (ModuleHost.assist, ADR 0066 §1) and the CLI
// processor on an account a module picks (ModuleHost.processors.cliOn,
// .cliAccount), as the host hands them to a module.

export const moduleAssist: NonNullable<ModuleHost['assist']> = {
  load: () => assistStore.load(),
  save: (choice) => assistStore.save(choice),
  onChanged: (listener) => assistStore.onChanged(listener),
  profiles: () => assistCatalog.listProfiles(),
  models: (profileId, refresh) => modelsFor(assistCatalog, profileId, refresh),
  check: (choice) => checkChoice(assistCatalog, choice),
};

export const moduleCliOn: NonNullable<ModuleHost['processors']['cliOn']> = (options) => createCliProcessor(options);

export const moduleCliAccount: NonNullable<ModuleHost['processors']['cliAccount']> = async (profileId) => {
  const found = await cliProcessorProfile(profileId);
  if (!found) return { available: false };
  return { available: true, label: found.profile.label, runtimeId: found.driver.runtimeId, limited: await accountLimit(found.snapshot) };
};
