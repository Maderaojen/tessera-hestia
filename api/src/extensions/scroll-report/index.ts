import path from 'node:path';
import { SCROLL_REPORT_CAPABILITY, SCROLL_REPORT_MODULE_ID } from '../../contract/scrollReport.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createScrollReportRouter } from './router.js';
import { scrollReportStore } from './store.js';

// Reports of a chat that won't scroll (docs/specs/scroll-report.md
// 「移除方式」), as a built-in module (ADR 0070): one route, its own
// capability and its own folder (scroll-reports/ under the state folder).
// Taking it out (this folder, its lines in main.ts) leaves the core as it
// was; the app then offers no report.

export function createScrollReportModule(host: ModuleHost): HestiaModule {
  const router = createScrollReportRouter({
    store: scrollReportStore(path.join(host.stateDir, 'scroll-reports')),
    sessionExists: (id) => host.sessions.recorded(id),
    http: host.http,
    requireLogin: (req, res, next) => host.auth.requireLogin(req, res, next),
  });
  return { id: SCROLL_REPORT_MODULE_ID, capabilities: [SCROLL_REPORT_CAPABILITY], routes: [{ path: '/scroll-reports', router }] };
}
