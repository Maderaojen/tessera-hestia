import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { PREVIEW_LINK_TTL_MS } from '../../contract/appPreviews.js';
import type { PreviewFile } from './store.js';

// A preview zip's download link: the
// updaters download natively, without the app's login, so the list hands
// each part a link that works alone for PREVIEW_LINK_TTL_MS —
// `<expires ms>.<HMAC-SHA256 of id, file and expiry, base64url>`. The
// secret lives in memory only: a restarted backend makes old links fail,
// and the app lists again.

export type PreviewLinks = {
  make(id: string, file: PreviewFile): string;
  valid(id: string, file: PreviewFile, link: string): boolean;
};

export function previewLinks(now: () => number = Date.now, secret: Buffer = randomBytes(32)): PreviewLinks {
  const mac = (id: string, file: string, expires: number) => createHmac('sha256', secret).update(`hestia-app-preview 1\n${id}\n${file}\n${expires}`).digest();
  return {
    make(id, file) {
      const expires = now() + PREVIEW_LINK_TTL_MS;
      return `${expires}.${mac(id, file, expires).toString('base64url')}`;
    },
    valid(id, file, link) {
      const match = /^(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(link);
      if (!match) return false;
      const expires = Number(match[1]);
      if (expires <= now() || expires > now() + PREVIEW_LINK_TTL_MS) return false;
      const given = Buffer.from(match[2], 'base64url');
      const wanted = mac(id, file, expires);
      return given.length === wanted.length && timingSafeEqual(given, wanted);
    },
  };
}
