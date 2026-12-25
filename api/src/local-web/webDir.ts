// Where the built web frontend this backend serves is:
// HESTIA_WEB_DIR when .env names one, else beside the API — `<api>/web` (where
// a release bundle will put it) or `<api>/../web/dist/client` (a source checkout
// whose web was built; the Cloudflare plugin writes the browser's files to
// dist/client and the Worker's to dist/<name>). A folder counts only with an index.html in it; with
// none, no pages are served.
import { existsSync } from 'node:fs';
import path from 'node:path';

function webDirCandidates(apiDir: string, configured: string | undefined): string[] {
  const named = configured?.trim();
  if (named) return [path.resolve(apiDir, named)];
  return [path.join(apiDir, 'web'), path.join(apiDir, '..', 'web', 'dist', 'client')];
}

export function findWebDir(apiDir: string, configured: string | undefined, exists: (file: string) => boolean = existsSync): string | null {
  return webDirCandidates(apiDir, configured).find((dir) => exists(path.join(dir, 'index.html'))) ?? null;
}
