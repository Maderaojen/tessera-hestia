import * as registry from '../registry/index.js';
import { deriveSessionActivity, type ManagedSession } from '../records/types.js';
import { resolvedBinding } from './binding.js';

// The model the running CLI last answered with, for the session list's CLI
// label: the CLI's own record of it, from the
// transcript the poller already reads (providers/cli-model.ts; its parse is
// cached). Display only — nothing decides anything by it.

export async function readCliModel(session: ManagedSession): Promise<string | null> {
  const activity = deriveSessionActivity(session);
  if (activity === 'ended' || activity === 'not_started' || activity === 'starting') return null;
  const binding = resolvedBinding(session);
  if (!binding?.adapter.readModel) return null;
  return binding.adapter.readModel(binding.file).catch(() => null);
}

/** Writes only what changed: every write is pushed to clients. */
export async function refreshCliModel(session: ManagedSession): Promise<void> {
  const model = await readCliModel(session);
  if ((session.cliModel ?? null) === model) return;
  await registry.updateSession(session.id, { cliModel: model });
}
