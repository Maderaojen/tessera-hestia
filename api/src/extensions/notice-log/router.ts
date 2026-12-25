import { Router } from 'express';
import type { NoticeEventsResponse } from '../../contract/noticeLog.js';
import type { ModuleHost } from '../../module-host/types.js';
import { t } from '../../i18n/index.js';
import { readNoticeCatalog, readNoticeEvents } from './events.js';
import { isDay, type Journal } from './journal.js';
import { analyzeDay, readDayReport, reportText, type AnalyzeDeps } from './analyze.js';
import { findingsOfDay, reconcileOnce, snapshotDisputes } from './reconcile.js';
import type { Recorder } from './record.js';

// The notice log's routes, behind the API's login:
// - POST /notice-events: the app's notice events (contract/noticeLog.ts),
//   only from a login (the app), never the local tool token a CLI holds;
//   each event's session must be one the host has; the app's notice
//   catalog with it, when sent (rule notice.unknown-id); a 「這則不對」
//   (kind disputed) snapshotted into the findings at once.
// - GET /notice-log/findings?day=: a day's findings (default today).
// - POST /notice-log/cli: `hestia notice-log findings [day]` (JSON, for the
//   nightly LLM step), `hestia notice-log reconcile` (a pass now),
//   `hestia notice-log analyze [day] [--dry-run]` (the analysis now, default
//   today; analyze.ts) and `hestia notice-log report [day]` (a report,
//   default the latest).

export type NoticeLogRouteDeps = {
  host: Pick<ModuleHost, 'auth' | 'http' | 'sessions' | 'paths'>;
  journal: Journal;
  recorder: Recorder;
  now?: () => Date;
  analysis: AnalyzeDeps;
};

export function noticeEventsRouter(deps: NoticeLogRouteDeps): Router {
  const router = Router();
  router.post('/', (req, res, next) => deps.host.auth.requireLogin(req, res, next), async (req, res) => {
    const events = readNoticeEvents(req.body);
    if (!events) {
      deps.host.http.sendError(res, 400, 'invalid_request', 'events must be a list');
      return;
    }
    const known = new Map<string, boolean>();
    for (const id of new Set(events.map((event) => event.sessionId))) known.set(id, await deps.host.sessions.recorded(id));
    const kept = events.filter((event) => known.get(event.sessionId));
    const receivedAt = (deps.now ?? (() => new Date()))().toISOString();
    // The catalog first, so the events after it in the journal are read against it.
    const catalog = readNoticeCatalog(req.body);
    if (catalog) deps.recorder.catalog(catalog, receivedAt);
    deps.recorder.notices(kept, receivedAt);
    // 「這則不對」: the session's last minutes kept with it now (rule notice.disputed).
    if (kept.some((event) => event.kind === 'disputed')) {
      await snapshotDisputes({ journal: deps.journal, now: deps.now }).catch((err: unknown) => console.error('[notice-log] notice_log_dispute_failed', err));
    }
    res.json({ accepted: kept.length } satisfies NoticeEventsResponse);
  });
  return router;
}

export function noticeLogRouter(deps: NoticeLogRouteDeps): Router {
  const router = Router();
  router.get('/findings', async (req, res) => {
    const day = typeof req.query.day === 'string' ? req.query.day : deps.journal.today();
    if (!isDay(day)) {
      deps.host.http.sendError(res, 400, 'invalid_request', 'day must be YYYY-MM-DD');
      return;
    }
    res.json(await findingsOfDay(deps.journal, day));
  });
  router.post('/cli', async (req, res) => {
    const argv = (req.body as { argv?: unknown } | undefined)?.argv;
    const args = Array.isArray(argv) && argv.every((arg) => typeof arg === 'string') ? argv as string[] : null;
    const usage = { stdout: t('noticeLog.cli.usage', { command: deps.host.paths.command }), exitCode: 2 };
    if (!args) { res.json(usage); return; }
    if (args[0] === 'findings' && args.length <= 2) {
      const day = args[1] ?? deps.journal.today();
      if (!isDay(day)) { res.json(usage); return; }
      res.json({ stdout: `${JSON.stringify(await findingsOfDay(deps.journal, day), null, 2)}\n`, exitCode: 0 });
      return;
    }
    if (args[0] === 'analyze' && args.length <= 3) {
      const rest = args.slice(1);
      const dryRun = rest.includes('--dry-run');
      const days = rest.filter((arg) => arg !== '--dry-run');
      const day = days[0] ?? deps.journal.today();
      if (days.length > 1 || !isDay(day) || rest.filter((arg) => arg === '--dry-run').length > 1) { res.json(usage); return; }
      const result = await analyzeDay(deps.analysis, day, { force: true, dryRun });
      res.json({ stdout: result.status === 'empty' ? `${t('noticeLog.report.empty', { day })}\n` : reportText(result.report), exitCode: 0 });
      return;
    }
    if (args[0] === 'report' && args.length <= 2) {
      const day = args[1] ?? await deps.journal.latestReportDay();
      if (day !== null && !isDay(day)) { res.json(usage); return; }
      const report = day ? await readDayReport(deps.journal, day) : null;
      if (!report) { res.json({ stdout: `${t('noticeLog.report.missing', { day: args[1] ? t('noticeLog.report.missingDay', { day: args[1] }) : '' })}\n`, exitCode: 1 }); return; }
      res.json({ stdout: reportText(report), exitCode: 0 });
      return;
    }
    if (args[0] === 'reconcile' && args.length === 1) {
      const found = await reconcileOnce({ journal: deps.journal, now: deps.now });
      res.json({ stdout: `${JSON.stringify({ day: deps.journal.today(), added: found.length })}\n`, exitCode: 0 });
      return;
    }
    res.json(usage);
  });
  return router;
}
