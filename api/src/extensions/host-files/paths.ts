import { HOST_FILES_LIMITS } from '../../contract/hostFiles.js';

// A path as a client sends it, checked
// before anything on disk is touched: one string, absolute, no NUL, within
// the length limits, no `.`, `..` or empty segment (nothing is simplified:
// `/a/link/..` under a symlink isn't what it reads as), the trailing `/`
// dropped. Not `~`, a relative path or a file:// URL: the client makes
// those absolute itself.

/** The path to read, or null when the query doesn't carry exactly one acceptable path. */
export function requestedPath(query: unknown): string | null {
  if (typeof query !== 'string' || !query.startsWith('/') || query.includes('\0')) return null;
  if (Buffer.byteLength(query, 'utf8') > HOST_FILES_LIMITS.pathBytes) return null;
  const trimmed = query.replace(/\/+$/, '');
  if (trimmed === '') return '/';
  for (const segment of trimmed.slice(1).split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return null;
    if (Buffer.byteLength(segment, 'utf8') > HOST_FILES_LIMITS.segmentBytes) return null;
  }
  return trimmed;
}
