import path from 'node:path';
import { NOTICE_EVENTS_CAPABILITY, NOTICE_LOG_MODULE_ID } from '../../contract/noticeLog.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { analyzeWhenDue, type AnalyzeDeps } from './analyze.js';
import { createJournal } from './journal.js';
import { reconcileOnce } from './reconcile.js';
import { createRecorder } from './record.js';
import { noticeEventsRouter, noticeLogRouter } from './router.js';
import { NOTICE_LOG_TUNING } from './tuning.js';

// The notice log,
// as a built-in module (ADR 0070): keeps the core's signals about the
// running CLIs (ModuleHost.signals: each send's way, what a turn waits on,
// launch screens, the transcript lookup) and the app's notice events
// (POST /api/notice-events, capability notice_events) in a journal a day
// under the state folder (notice-log/, 14 days, raw text, only on this
// host), and runs the reconcile rules (rules.ts) over it on the host's
// schedule, their findings a file a day, read by GET
// /api/notice-log/findings and `hestia notice-log findings`; once a day
// the findings sorted into issues (analyze.ts: the model on the AI-assist
// account, a report a day, technical tickets through
// ModuleHost.tickets.report), `hestia notice-log analyze|report`.
// Hooked in at: ModuleHost.signals, schedule, processors.cli and
// tickets.report, its two routes, its capability. Taking it out (this folder, its line in main.ts, its text
// files) leaves the core as it was: a signal nobody hears is never built,
// and the app sends no events without the capability.

export function createNoticeLogModule(host: ModuleHost, options: { now?: () => Date } = {}): HestiaModule {
  const dir = path.join(host.stateDir, 'notice-log');
  const journal = createJournal({ dir, now: options.now });
  const recorder = createRecorder(journal);
  const analysis: AnalyzeDeps = {
    journal, processor: (choice) => host.processors.cli(choice), locale: () => host.locale(), command: host.paths.command,
    runnerRoot: path.join(dir, 'runner'), now: options.now,
    report: host.tickets.report.bind(host.tickets),
  };
  const deps = { host, journal, recorder, now: options.now, analysis };
  return {
    id: NOTICE_LOG_MODULE_ID,
    capabilities: [NOTICE_EVENTS_CAPABILITY],
    routes: [
      { path: '/notice-events', router: noticeEventsRouter(deps) },
      { path: '/notice-log', router: noticeLogRouter(deps) },
    ],
    start() {
      host.signals?.on((signal) => recorder.signal(signal));
      host.schedule?.every({
        id: 'notice-log.reconcile',
        everyMs: NOTICE_LOG_TUNING.reconcileEveryMs,
        firstAfterMs: NOTICE_LOG_TUNING.reconcileFirstAfterMs,
        run: () => reconcileOnce({ journal, now: options.now }),
      });
      // Once a day, at a quiet hour: yesterday's findings sorted into issues, the report and tickets (analyze.ts).
      host.schedule?.every({
        id: 'notice-log.analyze',
        everyMs: NOTICE_LOG_TUNING.analyzeCheckEveryMs,
        firstAfterMs: NOTICE_LOG_TUNING.reconcileFirstAfterMs,
        run: () => analyzeWhenDue(analysis),
      });
    },
  };
}
