// Where this machine's Hestia installs are (ADR 0137): one fixed port per machine that says which installs it has and
// at which addresses, so an app never has to guess an install's own port —
// that one can be anything, and can move. What it says is only where to
// look: the app still asks the install itself (GET /api/health), and sends
// no login to an address that hasn't proven it holds it (identity.ts).

/** The one port a client may assume. Never changed: every app already out asks here. */
export const SIGNPOST_PORT = 8159;
export const SIGNPOST_PATH = '/hestia-installs';
export const SIGNPOST_VERSION = 1;
export const SIGNPOST_MODULE_ID = 'signpost';
export const SIGNPOST_CAPABILITY = 'signpost';

export type SignpostInstall = {
  /** Its command: `hestia` or `hestia-dev` (ApiHealth name). */
  name: string;
  /** Its port on this machine itself, what an SSH way forwards to. */
  port: number;
  /** Where other devices reach it; null when it has no such address. */
  url: string | null;
};
export type SignpostAnswer = { v: typeof SIGNPOST_VERSION; installs: SignpostInstall[] };

/** The installs an answer lists, those that make sense; null when it isn't a signpost's. */
export function readSignpostAnswer(value: unknown): SignpostInstall[] | null {
  const answer = value as Partial<SignpostAnswer> | null;
  if (!answer || typeof answer !== 'object' || answer.v !== SIGNPOST_VERSION || !Array.isArray(answer.installs)) return null;
  return answer.installs.filter(isSignpostInstall);
}

export function isSignpostInstall(value: unknown): value is SignpostInstall {
  const install = value as Partial<SignpostInstall> | null;
  return !!install && typeof install === 'object'
    && typeof install.name === 'string' && /^[a-z0-9-]{1,40}$/.test(install.name)
    && typeof install.port === 'number' && Number.isInteger(install.port) && install.port >= 1 && install.port <= 65535
    && (install.url === null || (typeof install.url === 'string' && install.url.startsWith('https://') && install.url.length <= 300));
}
