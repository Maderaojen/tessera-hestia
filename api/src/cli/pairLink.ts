// What `hestia pair` says about its link (the links themselves are
// device-joining/pairLink.ts's).
import { isTailnetUrl } from '../device-joining/pairLink.js';
import { t } from '../i18n/index.js';

/** What the phone needs before the link works. */
export function phoneReachHint(backendUrl: string): string {
  return isTailnetUrl(backendUrl)
    ? t('cli.pair.reachTailscale')
    : t('cli.pair.reach', { url: backendUrl });
}
