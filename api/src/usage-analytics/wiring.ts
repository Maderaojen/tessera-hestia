import path from 'node:path';
import { STATE_DIR } from '../config.js';
import { createUsageAnalytics } from './service.js';
import { discoverUsageSources, readUsageBindings } from './adapters.js';
import { hostScheduler } from '../schedule/index.js';

export const usageAnalytics = createUsageAnalytics({ dbPath: path.join(STATE_DIR, 'usage-analytics', 'usage.sqlite'), discoverSources: discoverUsageSources, readBindings: readUsageBindings });
/** Scans now and every minute after, on the host's schedule (ADR 0113). */
export function startUsageAnalyticsSchedule(): void {
  hostScheduler.every({ id: 'usage-analytics.scan', everyMs: 60_000, firstAfterMs: 0, run: () => usageAnalytics.refresh() });
}
