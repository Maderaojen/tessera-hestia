import os from 'node:os';
import { createHostSampler, type HostMetrics } from '@maderaojen/host-metrics';
import {
  HOST_STATUS_ALERT_CHECK_MS, HOST_STATUS_ALERT_REPEAT_MS, HOST_STATUS_ALERT_SUSTAIN_MS, HOST_STATUS_ALERTS_CAPABILITY,
  HOST_STATUS_CAPABILITY, HOST_STATUS_IDLE_STOP_MS, HOST_STATUS_IO_CAPABILITY, HOST_STATUS_SESSIONS_CAPABILITY, HOST_STATUS_INTERVAL_MS, HOST_STATUS_MODULE_ID, HOST_STATUS_HISTORY_MAX } from '../../contract/hostStatus.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { toSample, type DiskPaths, type ProcessOwners } from './report.js';
import { alertSettingsPath, alertSettingsStore } from './alertSettings.js';
import { sendAlert } from './alertPush.js';
import { createHostStatusAlerts, type HostStatusAlertDeps } from './alerts.js';
import { HOST_STATUS_FILES_CAPABILITY, HOST_STATUS_IDLE_CAPABILITY } from '../../contract/hostStatusUsage.js';
import { createConversationFiles, hostConversationFilesDeps, type ConversationFilesDeps } from './files.js';
import { hostIdleDeps, idleSessionsReport, type IdleSessionsDeps } from './idle.js';
import { createHostStatusRouter } from './router.js';
import { createPaneSessions, hostPaneSessionDeps } from './sessions.js';
import { createStuckJobs } from './stuck.js';
import { createHostStatusWatch, type HostStatusWatchDeps, type ScheduleEvery } from './watch.js';

// The whole host's load, like htop (ADR 0051):
// CPU per core, memory and swap, the disks holding Hestia's data and the
// home folder, network and disk throughput, temperature where the system
// tells it without root, load, and the processes using the most — names only;
// and the heavy jobs found stuck holding their place (stuck.ts, ModuleHost.jobs). Read through the
// host-platform seam (@maderaojen/host-metrics) and only while someone has
// the page open (watch.ts). Taking it out (this folder, its line in
// main.ts) leaves the backend as it was; upkeep (Hestia's own load) is a
// separate built-in module. Everything of the core through the module host (ADR 0070).

const START_GAP_MS = 500;

export type HostStatusOptions = Partial<Pick<HostStatusWatchDeps, 'now' | 'every' | 'wait'>> & {
  /** The readers (tests); the host platform's by default. */
  metrics?: HostMetrics | null;
  owners?: ProcessOwners;
  disks?: DiskPaths;
  /** Which session each pane is (tests); tmux and the registry by default. */
  paneSessions?: ReturnType<typeof createPaneSessions>;
  /** The alerts' setting, push and clock (tests); the state folder's file and the push system by default. */
  alerts?: Partial<Omit<HostStatusAlertDeps, 'sampler'>>;
  /** 工作階段's readers (tests); the host's sessions and the sampler's glance by default. */
  idle?: Partial<IdleSessionsDeps>;
  /** 對話檔案's readers (tests); the host's sessions.files by default (none: no 對話檔案). */
  files?: ConversationFilesDeps | null;
};

export function createHostStatusModule(host: ModuleHost, options: HostStatusOptions = {}): HestiaModule {
  const metrics = options.metrics !== undefined ? options.metrics : host.platform.metrics();
  const disks: DiskPaths = options.disks ?? [{ path: host.stateDir, role: 'state' }, { path: os.homedir(), role: 'home' }];
  const owners: ProcessOwners = options.owners ?? {
    hestiaPid: process.pid,
    aiNames: new Set(host.runtimes.processNames()),
    uid: process.getuid?.() ?? null,
  };
  const paneSessions = options.paneSessions ?? createPaneSessions(hostPaneSessionDeps(host));
  // The sampling and the alerts' check are passes on the host's schedule; without one, neither runs on its own.
  const every: ScheduleEvery = options.every ?? ((pass) => host.schedule?.every(pass) ?? { stop() {} });
  const watch = createHostStatusWatch({
    platform: metrics?.platform ?? 'unsupported',
    sampler: metrics ? createHostSampler(metrics, { disks: disks.map((entry) => entry.path), now: options.now }) : null,
    toSample: async (snapshot) => toSample(snapshot, owners, disks, await paneSessions.read()),
    intervalMs: HOST_STATUS_INTERVAL_MS,
    idleStopMs: HOST_STATUS_IDLE_STOP_MS,
    startGapMs: START_GAP_MS,
    historyMax: HOST_STATUS_HISTORY_MAX,
    ...options,
    every,
  });
  // Alerts (alerts.ts): their own sampler, without processes or throughput, running only while switched on.
  const store = alertSettingsStore(alertSettingsPath(host.stateDir));
  const alerts = metrics ? createHostStatusAlerts({
    sampler: createHostSampler(metrics, { disks: disks.map((entry) => entry.path), processes: false, network: false, diskIo: false }),
    load: () => store.load(),
    save: (settings) => store.save(settings),
    send: (message) => sendAlert(host.push, message),
    checkMs: HOST_STATUS_ALERT_CHECK_MS,
    sustainMs: HOST_STATUS_ALERT_SUSTAIN_MS,
    repeatMs: HOST_STATUS_ALERT_REPEAT_MS,
    every,
    ...options.alerts,
  }) : null;
  // 工作階段 (idle.ts): what each open session's programs hold, from one glance (no sampling started).
  const idleDeps: IdleSessionsDeps = {
    ...hostIdleDeps(host, async () => (await watch.glance()).latest?.sessionUsage ?? null),
    ...options.idle,
  };
  // 對話檔案 (files.ts): only on a host whose core says where the files are.
  const filesDeps = options.files !== undefined ? options.files : hostConversationFilesDeps(host);
  const files = filesDeps ? createConversationFiles(filesDeps) : null;
  return {
    id: HOST_STATUS_MODULE_ID,
    capabilities: [
      HOST_STATUS_CAPABILITY, HOST_STATUS_IO_CAPABILITY, HOST_STATUS_SESSIONS_CAPABILITY, HOST_STATUS_IDLE_CAPABILITY,
      ...(files ? [HOST_STATUS_FILES_CAPABILITY] : []), ...(alerts ? [HOST_STATUS_ALERTS_CAPABILITY] : []),
    ],
    routes: [{ path: '/host-status', router: createHostStatusRouter(watch, alerts, host.http, createStuckJobs(host.jobs, options.now), { idle: () => idleSessionsReport(idleDeps), files }) }],
    start: () => { void alerts?.start(); },
  };
}
