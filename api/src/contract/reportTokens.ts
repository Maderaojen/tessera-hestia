// A token another host's scripts send their reports with (`hestia
// report-token`): it
// opens POST /ledger/cli for the reports a host makes, for one project, and
// nothing else. Given out and taken back by the hestia command on this host.

export const REPORT_TOKEN_PREFIX = 'hestia-report.';
export const REPORT_TOKEN_NAME_MAX = 120;
export const REPORT_TOKEN_DAYS_MAX = 366;
export const REPORT_TOKEN_DAYS_DEFAULT = 180;
/** A host's short name, as its reports are signed with. */
export const REPORT_HOST = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/;

export type ReportToken = {
  id: string;
  /** Its name in the key list (dev-platform docs/secrets-naming.md). */
  name: string;
  /** The host that sends with it: what its reports say they come from. */
  host: string;
  /** The folder here whose project its reports are for. */
  folder: string;
  createdAt: number;
  expiresAt: number;
};

/** POST /report-tokens. */
export type ReportTokenRequest = { name: string; host: string; folder: string; days: number };
/** Its answer: the only time the token is given. */
export type ReportTokenCreated = { reportToken: ReportToken; token: string };
/** GET /report-tokens: the expired ones too, until they are taken back. */
export type ReportTokenList = { reportTokens: ReportToken[] };
