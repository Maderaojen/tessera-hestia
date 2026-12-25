import { getLaunchProfileCatalog, launchOptionOf } from '../launch-profiles/index.js';
import type { LaunchProfile } from '../runtimes/launch-profile.js';
import type { LaunchOption } from '../contract/meta.js';
import { listModels as listAccountModels } from '../model-lists/index.js';
import { cliProcessorProfile, cliProcessorRuntimeOf } from '../processors/cli/profiles.js';
import type { AssistCatalog } from './choice.js';

// The accounts AI assist can run on and their models: the launch profiles a
// CLI processor runs (Codex and Claude Code), and each one's model list.

export function assistLaunchOptions(profiles: LaunchProfile[]): LaunchOption[] {
  return profiles.filter((profile) => cliProcessorRuntimeOf(profile) !== null).map(launchOptionOf);
}

export const assistCatalog: AssistCatalog = {
  async listProfiles() {
    return assistLaunchOptions((await getLaunchProfileCatalog()).profiles);
  },
  async listModels(profileId, refresh) {
    const found = await cliProcessorProfile(profileId);
    if (!found?.driver.models) throw new Error('launch profile unavailable');
    const list = await listAccountModels(found.driver, found.snapshot, refresh);
    return { runtimeId: found.driver.runtimeId, source: found.driver.models.source, options: list.options, fetchedAt: list.fetchedAt };
  },
};
