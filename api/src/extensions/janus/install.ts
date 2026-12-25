import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * The installer for the Janus that ships with Hestia (scripts/install/janus.sh,
 * vendor/janus-*.tar.gz), from source (src/extensions/janus) or built
 * (dist/src/extensions/janus); null when this install has none.
 */
export async function installerPath(): Promise<string | null> {
  for (const relative of ['../../../scripts/install/janus.sh', '../../../../scripts/install/janus.sh']) {
    const path = fileURLToPath(new URL(relative, import.meta.url));
    try { await access(path); return path; } catch { /* compiled/source */ }
  }
  return null;
}
