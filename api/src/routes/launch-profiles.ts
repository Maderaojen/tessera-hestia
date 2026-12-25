import { Router } from 'express';
import type { LaunchOptionCatalog } from '../contract/index.js';
import { getLaunchProfileCatalog, launchOptionOf, type LaunchProfileCatalog } from '../launch-profiles/index.js';
import { t } from '../i18n/index.js';

export const launchProfilesRouter = Router();

launchProfilesRouter.get('/', async (_req, res) => {
  res.json(publicCatalog(await getLaunchProfileCatalog()));
});

launchProfilesRouter.post('/refresh', async (_req, res) => {
  res.json(publicCatalog(await getLaunchProfileCatalog(true)));
});

function publicCatalog(catalog: LaunchProfileCatalog): LaunchOptionCatalog {
  // Cached with the catalog; worded in the asking app's language. The
  // default accounts always work, whichever source failed.
  const problems = catalog.problems.map((problem) => ({ ...problem, message: t('launch.accounts.unreadable') }));
  return {
    profiles: catalog.profiles.map(launchOptionOf),
    discoveredAt: catalog.discoveredAt,
    accountDiscovery: { complete: problems.length === 0, problems },
    // Contract v1's field for apps older than accountDiscovery (until v2).
    janus: { available: catalog.extraSourcesAvailable && problems.length === 0, error: problems[0] ? { code: problems[0].code, message: problems[0].message } : null },
  };
}
