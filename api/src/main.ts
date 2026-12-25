import { startUsageAnalyticsSchedule } from './usage-analytics/wiring.js';
import { startAccountStatusSchedule } from './account-status/index.js';
import { isLoginSessionLive, issueLocalToolToken, loadSessionTokens, sweepExpiredLogins } from './auth/index.js';
import { reconcileLogins as reconcilePushLogins } from './push/index.js';
import { loadHostLocale } from './i18n/host-locale.js';
import { API_DIR, describeHostPaths, HOST, HOST_PATHS, isLoopbackHost, LOCAL_TOOL_TOKEN_PATH, LOGIN_SWEEP_INTERVAL_MS, PORT, SESSION_TOKENS_PATH, SSH_DEVICE_KEYS_PATH, SSH_FORWARD_PORT, SSH_OUTSIDE_PATH, STATE_DIR, TMUX_SOCKET } from './config.js';
import { createReportsTaken, createReportTokenStore, reportsTakenPath, reportTokensPath } from './report-tokens/index.js';
import http from 'node:http';
import os from 'node:os';
import { markSshForwardServer } from './ssh-forward/listener.js';
import { profileLimitedUntil } from './account-status/limits.js';
import { backfillDelegationSessionOrigins, delegation } from './delegation/wiring.js';
import { refreshCodexSandbox } from './permission-modes/codex-sandbox.js';
import { fork } from './fork/wiring.js';
import { startNotifications } from './notifications/index.js';
import { loadModules, registerModuleAccountSources, registerModuleCliSettings, registerModuleConversationRecaps, registerModuleFileRefs, registerModuleSendTakers, registerModuleStreamEvents, registerModuleTicketProjects, registerModuleWorktreeOwners, startModules } from './module-host/load.js';
import { createDeviceInviteModule } from './device-invite/index.js';
import { createExternalTmuxModule } from './external-tmux/index.js';
import { createContinuityModule } from './extensions/continuity/index.js'; // extension:continuity
import { createJanusModule } from './extensions/janus/index.js'; // extension:janus
import { createProviderManagementModule } from './extensions/provider-management/index.js'; // extension:provider-management
import { createScrollReportModule } from './extensions/scroll-report/index.js'; // extension:scroll-report
import { createSessionColorsModule } from './extensions/session-colors/index.js'; // extension:session-colors
import { createPinsModule } from './extensions/pins/index.js'; // extension:pins
import { createSessionNamingModule } from './extensions/session-naming/index.js'; // extension:session-naming
import { createConversationSearchModule } from './extensions/conversation-search/index.js'; // extension:conversation-search
import { createConversationFindModule } from './extensions/conversation-find/index.js'; // extension:conversation-find
import { createUpkeepModule } from './extensions/upkeep/index.js'; // extension:upkeep
import { createHostStatusModule } from './extensions/host-status/index.js'; // extension:host-status
import { createDevServersModule } from './extensions/dev-servers/index.js'; // extension:dev-servers
import { createAppPreviewsModule } from './extensions/app-previews/index.js'; // extension:app-previews
import { createDeployTimelineModule } from './extensions/deploy-timeline/index.js'; // extension:deploy-timeline
import { createProjectLinksModule } from './extensions/project-links/index.js'; // extension:project-links
import { createFolderMoveModule } from './extensions/folder-move/index.js'; // extension:folder-move
import { createDeviceApprovalModule } from './extensions/device-approval/index.js'; // extension:device-approval
import { createConnectPushModule } from './extensions/connect-push/index.js'; // extension:connect-push
import { COMMAND_NAME, maderaHome } from './config.js'; // extension:signpost
import { createSignpostModule, sharedSignpostDir } from './extensions/signpost/index.js'; // extension:signpost
import { createHostPeersModule } from './extensions/host-peers/index.js'; // extension:host-peers
import { createHostMaintenanceModule } from './extensions/host-maintenance/index.js'; // extension:host-maintenance
import { createHostInstallModule } from './extensions/host-install/index.js'; // extension:host-install
import { createHostFilesModule } from './extensions/host-files/index.js'; // extension:host-files
import { createSessionMentionModule } from './extensions/session-mention/index.js'; // extension:session-mention
import { createShellCommandsModule } from './extensions/shell-commands/index.js'; // extension:shell-commands
import { createConversationCompactionsModule } from './extensions/conversation-compactions/index.js'; // extension:conversation-compactions
import { createNoticeLogModule } from './extensions/notice-log/index.js'; // extension:notice-log
import { createRecapModule } from './extensions/recap/index.js'; // extension:recap
import { createModuleHost } from './module-host/ports.js';
import { registerCorePathOwners } from './relocation/wiring.js';
import type { ModuleRoute } from './module-host/types.js';
import { startPolling } from './polling/index.js';
import { registerLaunchContext } from './runtimes/launch-context.js';
import { registerQueueGuard } from './host-load/queue-guard.js';
import { registerCliLifecycle } from './cli-events/index.js';
import { registerUsageStatusline } from './usage-statusline/index.js';
import { backfillRevisedTurns } from './sync/turns.js';
import { migrateTurnNumbers } from './sync/turn-number-migration.js';
import { createApp } from './server.js';
import { allowedOrigins, publicAddresses } from './server.js'; // extension:signpost
import { takeBackRevokedLogins, type DeviceKeyRouterDeps } from './ssh-access/deviceKeyRouter.js';
import { fileDeviceKeyStore } from './ssh-access/deviceKeys.js';
import { hostSshDeps } from './ssh-access/hostSshDeps.js';
import { sshdTestOutput } from './ssh-access/sshdTest.js';
import { createLocalWeb, findWebDir } from './local-web/index.js';
import { noticeDevicesAdded, remoteAway, sharedRemoteControl, type WayDeps } from './remote-control/index.js';
import { readSshdBanner, readSshdConfig, sshdPort } from './ssh-access/sshdInfo.js';
import { writeOutsideAddress } from './ssh-access/outsideAddress.js';
import { hostPlatform } from './host-platform/index.js';
import { addNoCommandToOldLines } from './ssh-access/noCommandOnStart.js';
import * as registry from './registry/index.js';
import { activeMultiplexer, multiplexerCapabilities, MultiplexerError, scrubSecretEnv, useSessionServers } from './multiplexer/index.js';
import { forgetSpawnWorktreePaths } from './spawn/roots.js';
import { spawnClosable, wireSpawn } from './spawn/wiring.js';
import { startLoginPathRefresh } from './programs/login-path.js';
import { handOverOwnStarts } from './module-host/wiring.js';
import { createShutdown, onShutdownSignals } from './shutdown/index.js';
import { adoptHostApp, launcherWatch } from './host-platform/host-app.js';
import { hostScheduler } from './schedule/index.js';
import { announceRestart } from './streams/mux.js';
import { endEveryStream } from './streams/sse.js';

// First, before anything else: never listen where another machine could
// reach the API directly (see config.ts HOST).
if (!isLoopbackHost(HOST)) {
  console.error(
    `hestia: refusing to start: HOST=${HOST} is not a loopback address. This API is full access to this machine and only listens on 127.0.0.1 (or ::1, localhost). ` +
      'Reach it from other devices through Tailscale (scripts/install.sh --tailscale) or the Hestia app\'s SSH mode, never by exposing the port. ' +
      'Remove HOST from .env, or re-run scripts/install.sh, which resets it.',
  );
  process.exit(1);
}

// macOS: the app the LaunchAgent runs node under, the program its folder
// permissions belong to (host-platform/host-app.ts), taken out of the
// environment before anything is started; and stopped as on a stop signal
// should that app go first.
if (adoptHostApp()) hostScheduler.every(launcherWatch({ launcher: process.ppid, onGone: () => process.kill(process.pid, 'SIGTERM') }));

// Which state dir, tmux prefix and archive this run picked (and whether
// .env chose them), once, so a surprise is visible in the journal.
for (const line of describeHostPaths(HOST_PATHS)) console.log(`hestia ${line}`);
console.log(`hestia tmux server: -L ${TMUX_SOCKET}`);
// The terminal multiplexer this run uses (HESTIA_MULTIPLEXER, ADR 0079): a
// name this backend doesn't have stops it here, never falls back to tmux.
try {
  console.log(`hestia multiplexer: ${activeMultiplexer().id}`);
} catch (err) {
  if (!(err instanceof MultiplexerError)) throw err;
  console.error(`hestia: refusing to start: ${err.code}: ${err.message}`);
  process.exit(1);
}

// A tmux server started before children got a scrubbed env still hands the
// API's secrets to every new pane; clear them before anything can create
// one. Panes already running keep their copy until they are restarted.
// Every tmux command goes to the server its session is on.
useSessionServers(registry.tmuxSocketFor);
await scrubSecretEnv();
await issueLocalToolToken(LOCAL_TOOL_TOKEN_PATH);
// The probes' PATH also gets the login shell's (programs/login-path.ts), read in the background.
startLoginPathRefresh();
// Before listening: a request must never be answered from an empty token
// map (a logged-in phone would be told to log in again), and the file must
// be read before anything writes it.
await loadSessionTokens(SESSION_TOKENS_PATH);
// Before anything writes text for the person (i18n/host-locale.ts).
await loadHostLocale();
// spawn/ reads the delegations' and branch lines' records through a port.
wireSpawn();
// Delegation and branch line worktrees that sessions opened in them added
// to their project's paths before they were kept apart (spawn/roots.ts).
await forgetSpawnWorktreePaths().then(
  (removed) => { if (removed) console.log(`[spawn] took ${removed} worktree path(s) out of projects`); },
  (err: unknown) => console.error('[spawn] could not take worktree paths out of projects', err),
);
// The modules, all plugged into the one host (module-host/, ADR 0070):
// the add-on modules (外加模組, api/modules/*), if this build has any.
// Plus the core's own pieces for sharing the connection (device-invite/index.ts)
// and moving in a tmux opened outside Hestia (external-tmux/index.ts).
// The built-in modules (內建模組, src/extensions/, ADR 0044) follow, one
// line each, tagged for scripts/check-extension-removal.mjs;
// HESTIA_EXTENSIONS_DISABLED leaves any of them out (npm run test:no-janus
// runs that way).
// The core's owners of remembered paths, before any module adds its own: a
// folder moved or renamed updates them in this order (relocation/, ADR 0102).
registerCorePathOwners();
const host = createModuleHost();
// Moving in a tmux opened outside Hestia only where the multiplexer can (externalSessions):
// without the module, /meta has no external_tmux and the app shows none of it.
const modules = [
  ...await loadModules(host), createDeviceInviteModule(),
  ...(multiplexerCapabilities().externalSessions ? [createExternalTmuxModule({ accountLimitedUntil: profileLimitedUntil })] : []),
];
const extensionsOff = new Set((process.env.HESTIA_EXTENSIONS_DISABLED ?? '').split(',').map((id) => id.trim()));
// Routes that answer without a login: only a built-in module listed here can add them (server.ts).
const publicRoutes: ModuleRoute[] = [];
if (!extensionsOff.has('continuity')) { const continuity = createContinuityModule(host); if (continuity) modules.push(continuity); } // extension:continuity
if (!extensionsOff.has('janus')) modules.push(createJanusModule(host)); // extension:janus
if (!extensionsOff.has('provider-management') && process.env.HESTIA_PROVIDER_MANAGEMENT !== '0') modules.push(createProviderManagementModule(host)); // extension:provider-management
if (!extensionsOff.has('scroll-report')) modules.push(createScrollReportModule(host)); // extension:scroll-report
if (!extensionsOff.has('session-colors')) modules.push(createSessionColorsModule(host)); // extension:session-colors
// What is pinned on this host, the same on every device (ADR 0128).
if (!extensionsOff.has('pins')) modules.push(createPinsModule(host)); // extension:pins
// Naming sessions from their latest turns, on the AI-assist account (ADR 0066 §3).
if (!extensionsOff.has('session-naming')) modules.push(createSessionNamingModule(host)); // extension:session-naming
if (!extensionsOff.has('conversation-search')) modules.push(createConversationSearchModule(host)); // extension:conversation-search
if (!extensionsOff.has('conversation-find')) modules.push(createConversationFindModule(host)); // extension:conversation-find
if (!extensionsOff.has('upkeep')) modules.push(createUpkeepModule(host)); // extension:upkeep
if (!extensionsOff.has('host-status')) modules.push(createHostStatusModule(host)); // extension:host-status
// The dev servers on the host, by the session that started them.
if (!extensionsOff.has('dev-servers')) modules.push(createDevServersModule(host)); // extension:dev-servers
// The worktrees' app previews Hestia Dev can switch to, their zips by a short-lived link in front of the login.
if (!extensionsOff.has('app-previews')) { const appPreviews = createAppPreviewsModule(host, { dir: process.env.HESTIA_PREVIEWS_DIR }); modules.push(appPreviews.module); publicRoutes.push(...appPreviews.publicRoutes); } // extension:app-previews
if (!extensionsOff.has('deploy-timeline')) modules.push(createDeployTimelineModule(host)); // extension:deploy-timeline
// Each project's important links, and the ones the host finds for it.
if (!extensionsOff.has('project-links')) modules.push(createProjectLinksModule(host, { sideloadSite: process.env.HESTIA_SIDELOAD_SITE })); // extension:project-links
// Moving or renaming a project's folder, and every path remembered in it updated.
if (!extensionsOff.has('folder-move')) { const folderMove = createFolderMoveModule(host); if (folderMove) modules.push(folderMove); } // extension:folder-move
// Approving another device's sign-in from a signed-in one, with its open routes.
if (!extensionsOff.has('device-approval')) { const deviceApproval = createDeviceApprovalModule(host); modules.push(deviceApproval.module); publicRoutes.push(...deviceApproval.publicRoutes); } // extension:device-approval
// Pushing this host's connection to a device that only shows a QR code.
if (!extensionsOff.has('connect-push')) modules.push(createConnectPushModule(host)); // extension:connect-push
// Tokens another host reads this one's status with, given out and taken back by the user's login.
if (!extensionsOff.has('host-peers')) { const hostPeers = createHostPeersModule(host); modules.push(hostPeers.module); publicRoutes.push(...hostPeers.publicRoutes); } // extension:host-peers
// The machine's fixed port saying where its Hestia installs are, whatever ports they moved to.
if (!extensionsOff.has('signpost')) modules.push(createSignpostModule(host, { sharedDir: sharedSignpostDir(STATE_DIR, maderaHome(process.env, os.homedir())), install: { v: 1, name: COMMAND_NAME, port: PORT, url: publicAddresses()[0] ?? null, origins: [...allowedOrigins()] } })); // extension:signpost
if (!extensionsOff.has('host-maintenance')) modules.push(createHostMaintenanceModule(host)); // extension:host-maintenance
// What Hestia put on this host, and removing it from the app.
if (!extensionsOff.has('host-install')) modules.push(createHostInstallModule(host)); // extension:host-install
// Reading the host's files for the user's own login.
if (!extensionsOff.has('host-files')) modules.push(createHostFilesModule(host)); // extension:host-files
// Calling another session from a conversation: 去看 and 傳話.
if (!extensionsOff.has('session-mention')) modules.push(createSessionMentionModule(host)); // extension:session-mention
// `!` commands Hestia runs itself for a CLI that doesn't record them.
if (!extensionsOff.has('shell-commands')) modules.push(createShellCommandsModule(host)); // extension:shell-commands
// Where a conversation's CLI compacted it, with its summary.
if (!extensionsOff.has('conversation-compactions')) modules.push(createConversationCompactionsModule(host)); // extension:conversation-compactions
// The chat's notices and the signals they came from, kept a day a file and reconciled.
if (!extensionsOff.has('notice-log')) modules.push(createNoticeLogModule(host)); // extension:notice-log
// Each conversation's recap: what the user asked for and how far it got.
if (!extensionsOff.has('recap')) { const recap = createRecapModule(host); if (recap) modules.push(recap); } // extension:recap
// Before anything reads accounts (launch options, usage probes, analytics).
registerModuleAccountSources(modules);
// What every CLI is told at launch: the user's "session" is a 工作階段 (runtimes/launch-context.ts).
registerLaunchContext();
// Test runs, builds, devices and servers go through the host's queue (host-load/queue-guard.ts, tessera-fleet ADR 0015).
registerQueueGuard();
// Every CLI's hook telling Hestia when its turns start and end (cli-events/).
registerCliLifecycle();
// Claude accounts' usage from their launches' status line (usage-statusline/).
registerUsageStatusline();
registerModuleCliSettings(modules);
// Chat file links outside a session's folders, answered by a module (host-files).
registerModuleFileRefs(modules);
registerModuleWorktreeOwners(modules);
// A send a module runs itself instead of the CLI (shell-commands: an unrecorded `!` command).
registerModuleSendTakers(modules);
// The project a ticket is in, answered by the ledger (for app-previews' grouping).
registerModuleTicketProjects(modules);
// Events a module adds to the session streams.
registerModuleStreamEvents(modules);
// Where a conversation's recap is (the recap module's).
registerModuleConversationRecaps(modules);
// The web frontend for the browser on this machine, when there is a build of it (local-web/).
const webDir = findWebDir(API_DIR, process.env.HESTIA_WEB_DIR);
console.log(webDir ? `hestia web pages: ${webDir} (http://${HOST.includes(':') ? `[${HOST}]` : HOST}:${PORT}/)` : 'hestia web pages: none (no web build; HESTIA_WEB_DIR)');
// 遠端控制 (remote-control/): opened after the saved logins are read, so a
// host without remote-control.json yet that someone already controls from
// another device starts with it on (migration.ts), and nobody is cut off.
const remoteControl = await sharedRemoteControl();
console.log(`hestia remote control: ${remoteControl.current().on ? 'on' : 'off'}`);
noticeDevicesAdded();
// This machine's SSH, once: remote control's ways and 連線方式 › 加上 ask the same sshd.
const hostSsh = hostSshDeps();
const remoteWays: WayDeps = {
  port: PORT,
  tailscaleStatus: hostSsh.tailscaleStatus,
  tailscaleServe: () => hostPlatform().software.tailscaleServe(),
  sshPort: async () => sshdPort(await readSshdConfig(hostSsh.sshdConfigPath)),
  // Shorter than authorizing's: the remote control page waits on it.
  banner: (port) => readSshdBanner(port, 1500),
  remoteLoginSetting: hostSsh.remoteLoginSetting,
  outsideAddress: hostSsh.outsideAddress,
  away: async () => remoteAway(hostPlatform().id, await hostPlatform().away.facts()),
};
const pages = webDir ? createLocalWeb({ dir: webDir, control: () => remoteControl.current() }) : null;
// 連線方式 › 加上 (ssh-access/deviceKeyRouter.ts): this account's SSH, the keys devices added.
const sshDevices: DeviceKeyRouterDeps = {
  ...hostSsh,
  store: fileDeviceKeyStore(SSH_DEVICE_KEYS_PATH),
  sshdTest: () => sshdTestOutput(),
  remoteControlOn: () => remoteControl.current().on,
  saveOutsideAddress: (endpoint) => writeOutsideAddress(SSH_OUTSIDE_PATH, endpoint),
};
// A device removed, signed out or lapsed takes its SSH lines with it, and
// push's action keys whose login no longer holds go (both reconciled now
// against the logins read above). A login nobody uses again is found
// lapsed by the sweep, so what is tied to it doesn't wait for its return.
takeBackRevokedLogins(sshDevices);
void reconcilePushLogins(isLoginSessionLive).catch((err: unknown) => console.error('[push] push_login_end_failed: action keys could not be checked against the logins', err));
hostScheduler.every({ id: 'auth.login-sweep', everyMs: LOGIN_SWEEP_INTERVAL_MS, run: () => { sweepExpiredLogins(); } });
// What another host's scripts send their reports with (`hestia report-token`).
const reportTokens = { store: createReportTokenStore(reportTokensPath(STATE_DIR)), taken: createReportsTaken(reportsTakenPath(STATE_DIR)) };
const app = createApp({ modules, publicRoutes, pages, remoteControl: { store: remoteControl, ways: remoteWays }, sshDevices, reportTokens });
// Before polling, so no import races it: turn numbers put in order once
// (sync/turn-number-migration.ts, backed up first), then stored turns
// re-read with the current parser (sync/turns.ts, backed up first when
// any changes).
await migrateTurnNumbers().then(
  (result) => { if (result.conversations) console.log(`[turns] put turn numbers in order in ${result.conversations} conversation(s), backup in ${result.backup}`); },
  (err: unknown) => console.error('[turns] turn_numbers_migration_failed: could not run the turn number migration', err),
);
await backfillRevisedTurns().then(
  (result) => { if (result.turns) console.log(`[turns] re-read ${result.turns} stored turn(s) from their transcripts, backup in ${result.backup}`); },
  (err: unknown) => console.error('[turns] turn_revision_backfill_failed: could not re-read stored turns', err),
);
startPolling();
startNotifications();
void startAccountStatusSchedule();
startUsageAnalyticsSchedule();
delegation.start();
void backfillDelegationSessionOrigins().then(
  (filled) => { if (filled) console.log(`[delegation] recorded the delegation on ${filled} delegate session(s)`); },
  (err: unknown) => console.error('[delegation] could not record delegations on their sessions', err),
);
fork.start();
// Finished branch lines and delegations, for the session list to offer closing (spawn/closable.ts).
spawnClosable.start();
// Whether Codex's sandbox works here, for its auto permission mode (ADR 0027).
void refreshCodexSandbox().then((available) => {
  if (!available) console.warn('[permission-modes] Codex sandbox unavailable on this host; Codex auto mode is not offered');
});
startModules(modules);
void addNoCommandToOldLines();

const apiServer = app.listen(PORT, HOST, () => {
  console.log(`hestia listening on http://${HOST.includes(':') ? `[${HOST}]` : HOST}:${PORT}`);
  // From the process starting to listening, to find where a restart's time
  // goes (an update's took about 24 s, 2026-11-19; docs/plans/host-routes.md「主機在更新」).
  console.log(`hestia started in ${Math.round(process.uptime() * 1000)} ms (process start to listening)`);
});
// The SSH listener: the same app on a port of its own, the one device keys
// forward to (ssh-forward/listener.ts). Not
// getting it (the port taken) leaves the API as it is: devices whose line
// still allows the API's own port keep working, the rest of the host too.
const sshServer = markSshForwardServer(http.createServer(app))
  .on('error', (error) => console.error(`[ssh-access] ssh_listener_failed: could not listen on ${HOST}:${SSH_FORWARD_PORT} for SSH ways`, error))
  .listen(SSH_FORWARD_PORT, HOST, () => console.log(`hestia SSH ways: ${HOST.includes(':') ? `[${HOST}]` : HOST}:${SSH_FORWARD_PORT}`));
// Stopping (an update's restart, Ctrl-C): the apps are told the host is
// restarting first, then it stops within a few seconds (shutdown/index.ts)
// and goes as the signal would have taken it, for launchd and systemd.
const stopListening = onShutdownSignals(createShutdown({
  announce: announceRestart,
  stopSchedule: () => hostScheduler.stop(),
  handOver: handOverOwnStarts,
  settle: registry.settled,
  endStreams: endEveryStream,
  servers: [apiServer, sshServer],
  exit: (signal) => {
    stopListening();
    process.kill(process.pid, signal);
    // Should the signal not take it (ignored elsewhere): gone all the same.
    setTimeout(() => process.exit(1), 1_000).unref();
  },
}));
