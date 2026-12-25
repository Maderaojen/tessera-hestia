import path from 'node:path';
import type { ModuleHost } from '../../module-host/types.js';

type Programs = Pick<ModuleHost['programs'], 'find'>;

/**
 * Where this host's `janus` is: HESTIA_JANUS_BIN alone when set (an
 * absolute path), else PATH, then the user's program folder (`userBin`,
 * ~/.local/bin). The path as found, not resolved: ~/.local/bin/janus links
 * to the current version, and a resolved path (…/versions/<v>/…) is gone
 * after an upgrade. The lookup is the host's (ModuleHost programs.find).
 */
export async function findJanus(programs: Programs, userBin: string): Promise<string | null> {
  const override = process.env.HESTIA_JANUS_BIN;
  if (override) return isExecutable(programs, override).then((ok) => (ok ? override : null));
  return programs.find('janus', [userBin]);
}

/** Whether a recorded janus path is still a program (a snapshot's fallback). */
export async function isExecutable(programs: Programs, file: string): Promise<boolean> {
  return path.isAbsolute(file) && (await programs.find(file)) !== null;
}
