import { existsSync } from 'node:fs';
import path from 'node:path';

/** The app's address for 主機軟體. */
export const HOST_MAINTENANCE_ADDRESS = '/host-software';

/**
 * install.sh of the installation running this code: the first folder up
 * from here holding scripts/install.sh (api/ in a checkout or a release
 * bundle, whether running from src/ or dist/src/).
 */
export function findInstallScript(from: string = import.meta.dirname): string {
  for (let dir = from; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'scripts', 'install.sh');
    if (existsSync(candidate)) return candidate;
  }
  return 'api/scripts/install.sh';
}
