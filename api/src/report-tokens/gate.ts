import type { Request, RequestHandler } from 'express';
import { bearerToken } from '../auth/index.js';
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY } from '../contract/idempotency.js';
import { REPORT_TOKEN_PREFIX, type ReportToken } from '../contract/reportTokens.js';
import { sendError } from '../http/errors.js';
import type { ReportTokenStore } from './store.js';
import type { ReportsTaken, TakenAnswer } from './taken.js';

// What a report token opens (contract/reportTokens.ts), decided here alone:
// server.ts runs this right before requireAuth, and a request carrying one
// never gets past it but as a report. Everything else with such a token is
// refused, whatever other credential is beside it.
//
// - Only POST /ledger/cli, and only the words in REPORTS: what a host's
//   scripts tell (scripts/lib/ledger-host.mjs), and `taps open`, the
//   question they ask first. No other `ledger …` command.
// - The project is the token's (its folder replaces any the body names),
//   and it is never a session's: the header naming one is dropped.
// - A report carries an id (Idempotency-Key) and is taken once; the same id
//   again gets the first answer (taken.ts). One the ledger refused isn't
//   remembered: it may be sent again.

type Sub = readonly string[] | null;
/** The first word of a report, and the second where only some are allowed. */
const REPORTS: Readonly<Record<string, Sub>> = {
  nightly: null,
  deploy: null,
  taps: ['stuck', 'nightly', 'verify', 'open'],
  browser: ['known'],
};
const REPORT_ROUTE = /^\/ledger\/cli\/?$/;
/** Names the calling session (cli/modules.ts, module-host/sessions.ts identify). */
const TMUX_HEADER = 'x-hestia-tmux';

const reporters = new WeakMap<object, ReportToken>();
/** The report token a request was let in with; null for any other. */
export const reporterOf = (req: object): ReportToken | null => reporters.get(req) ?? null;

function wordsOf(req: Request): string[] | null {
  const argv = (req.body as { argv?: unknown } | undefined)?.argv;
  return Array.isArray(argv) && argv.every((word) => typeof word === 'string') ? argv : null;
}

function isReport(argv: readonly string[]): boolean {
  const [first = '', second = ''] = argv;
  if (!Object.hasOwn(REPORTS, first)) return false;
  const subs = REPORTS[first];
  return !subs || subs.includes(second);
}

const isTaken = (status: number, body: unknown): body is TakenAnswer =>
  status === 200 && (body as { exitCode?: unknown } | null)?.exitCode === 0 && typeof (body as { stdout?: unknown }).stdout === 'string';

export function reportTokenGate(store: ReportTokenStore, taken: ReportsTaken): RequestHandler {
  const underWay = new Set<string>();
  return async (req, res, next) => {
    const token = bearerToken(req.headers);
    if (!token?.startsWith(REPORT_TOKEN_PREFIX)) {
      next();
      return;
    }
    await Promise.all([store.ready(), taken.ready()]);
    const reporter = store.verify(token);
    if (!reporter) {
      sendError(res, 401, 'not_authenticated', 'not a report token, or one expired or taken back');
      return;
    }
    const argv = req.method === 'POST' && REPORT_ROUTE.test(req.path) ? wordsOf(req) : null;
    if (!argv || !isReport(argv)) {
      sendError(res, 403, 'login_required', 'a report token only sends a host\'s reports (POST /ledger/cli)');
      return;
    }
    delete req.headers[TMUX_HEADER];
    // A script's request, not the app's: its language isn't the host's (i18n/http.ts rememberInterfaceLocale).
    delete req.headers['accept-language'];
    req.body = { argv, cwd: reporter.folder };
    reporters.set(req, reporter);
    if (argv[0] === 'taps' && argv[1] === 'open') {
      next();
      return;
    }

    const key = req.get(IDEMPOTENCY_HEADER);
    if (!key || !IDEMPOTENCY_KEY.test(key)) {
      sendError(res, 400, 'invalid_request', `a report needs its id: ${IDEMPOTENCY_HEADER}, 8–128 of A-Z a-z 0-9 _ -`);
      return;
    }
    // Kept here, for longer than http/idempotency.ts does and without the refusals it would give again.
    delete req.headers[IDEMPOTENCY_HEADER.toLowerCase()];
    const id = `${reporter.host} ${key}`;
    const before = taken.answerOf(id);
    if (before) {
      res.json(before);
      return;
    }
    if (underWay.has(id)) {
      sendError(res, 409, 'idempotency_key_in_progress', 'this report is still being taken');
      return;
    }
    underWay.add(id);
    // Under way until answered: a cut connection doesn't stop the route, so 'close' says nothing.
    // 'finish' is for an answer not through res.json (no ledger here: Express's own 404).
    res.on('finish', () => { underWay.delete(id); });
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      const written = isTaken(res.statusCode, body) ? taken.add(id, { stdout: body.stdout, exitCode: 0 }) : Promise.resolve();
      void written
        .catch((error: unknown) => console.error('[report-tokens] report_taken_unwritten: a report sent again after a restart would be written twice', error))
        .then(() => {
          underWay.delete(id);
          json(body);
        });
      return res;
    };
    next();
  };
}
