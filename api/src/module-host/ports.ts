import { CreateFolderError, createFolder } from '../files/create-folder.js';
import { folderMarker } from '../files/folder-marks.js';
import {
  bearerToken, granterForRequest, loginSource, persistSessionRevocations, revokePairing, sessionAccountForRequest, verifyCredentials,
} from '../auth/index.js';
import { isLoginLocked, recordLoginFailure } from '../auth/lockout.js';
import { cancelPairingCode, issuePairingCode, pairingStatus } from '../auth/pairing.js';
import { joiningSwitch } from '../remote-control/shared.js';
import { listedWebFrontend, pairBackendUrl } from '../device-joining/pairLink.js';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { stateDirInstallId } from '../identity/index.js';
import { API_DIR, COMMAND_NAME, HOME, PAIRING_CODE_TTL_MS, PORT, STATE_DIR, UPLOADS_DIR, USER_BIN_DIR } from '../config.js';
import { probePath } from '../programs/probe-path.js';
import { MAX_POLL_PACE, POLL_TICK_CHANNEL, pollPace, setPollPace, type PollTickMeasure } from '../host-load/report.js';
import { transcriptReadStats } from '../providers/jsonl.js';
import { listAllSessions } from '../registry/index.js';
import { isShellCommand, closeOwnSession, listOwnSessions } from '../multiplexer/index.js';
import { deniedIdentityTier, deniedTier, refreshAccountHomes } from '../denied-paths/index.js';
import { mkdirPrivate, writePrivateFile } from '../files/privateFile.js';
import { readScopeRoots } from '../files/read-scope.js';
import { GitError, git } from '../git/run.js';
import { repoIdentity } from '../git/repo-identity.js';
import { folderWorkingState, readRemotes } from '../git/repo-reader.js';
import { projectOfClone } from '../projects/cloneOf.js';
import { changedFilesOf } from '../git/changed-files.js';
import { mergeCommits, mergedPullRequests } from '../git/merges.js';
import { ticketsAboutOf, ticketsOfPullRequestOf, ticketsSeenOf } from './ticket-deliveries.js';
import { branchCommits, branchFiles, commitIn, commitsSince, commitSubjects, contains, defaultBranch, hasChange, landedIn } from '../git/landing.js';
import { rolloutDeploys } from '../deploys/rollout.js';
import { forgeAdapter } from '../git/pr-checks.js';
import { heavyQueueReader } from '../host-load/heavy-jobs.js';
import { approveInRepo, findApprove, fleetHealth, findQueueTool } from '../host-load/tessera-queue.js';
import { workflowReader } from '../project-workflow/index.js';
import { PermissionPending, protectedFolders } from '../host-platform/protected-folders.js';
import { commandOnPath, listAccounts } from '../account-status/accounts.js';
import { refreshAfterLogin, requestRefresh } from '../account-status/index.js';
import { accountLimits, accountOfProfile, accountRemainingPercent } from '../account-status/limits.js';
import { loginEnv } from '../account-status/login.js';
import { accountIdFor, launchProfileIdFor, NATIVE_ACCOUNT_NAME, NATIVE_SOURCE } from '../accounts/ids.js';
import { listSourceAccounts, manageableSources } from '../accounts/registry.js';
import { AccountSourceError } from '../accounts/types.js';
import { attachmentsInText } from '../uploads/attachments.js';
import { childEnv } from '../programs/child-env.js';
import { getLaunchProfileCatalog, launchOptionOf, nativeProfiles } from '../launch-profiles/index.js';
import { currentLocale } from '../i18n/index.js';
import { getProject, listProjects } from '../project-store/index.js';
import { projectFolders, projectOfFolder } from '../contract/projectFolders.js';
import { findProgram } from '../programs/command-path.js';
import { hostPlatform } from '../host-platform/index.js';
import { installedServiceName, runCommand } from '../host-platform/shared.js';
import * as push from '../push/index.js';
import { accountHomeRuntimeFor, accountRuntimeFor, runtimeDrivers } from '../runtimes/index.js';
import { assistCliProcessor } from '../assist/processor.js';
import { sendError } from '../http/errors.js';
import { reporterOf } from '../report-tokens/index.js';
import { isLoginRequest, requireLogin } from '../routes/login-guard.js';
import { permissionModeAllowed } from '../routes/permission-modes.js';
import { openSse } from '../streams/sse.js';
import type { ErrorCode } from '../contract/errors.js';
import { moduleSessionCli } from './session-cli.js';
import { createModuleSessions } from './sessions.js';
import { moduleAssist, moduleCliAccount, moduleCliOn } from './assist.js';
import { moduleConversations, moduleDialogue } from './conversations.js';
import { folderMover, ownFolders, relocation, sessionsBusyIn } from '../relocation/wiring.js';
import { moduleWorktrees } from './worktrees.js';
import { conversationPlaces, moduleDelegations, moduleForks, moduleSessionStart } from './wiring.js';
import { hostAdmission } from '../admission/index.js';
import { hostScheduler } from '../schedule/index.js';
import { onSignal } from '../signals/index.js';
import { ticketProjectOf } from './ticket-projects.js';
import { ticketSessionOf } from './ticket-sessions.js';
import { openTicketsOf } from './open-tickets.js';
import { readSpawnedWork } from './spawned-work.js';
import { parkedWorktreesOf } from './parked-worktrees.js';
import { modulePeers } from './peer-shares.js';
import { systemReportTo } from './system-reports.js';
import { ticketLookFactsOf, ticketsPassedTo } from './ticket-looks.js';
import { createFirstMessage } from '../launch-guard/first-message.js';
import { answerScreen, readScreen } from '../launch-guard/screen.js';
import { checkDelivered } from '../services/app-send.js';
import { MODULE_HOST_VERSION, type ModuleHost } from './types.js';

// What Hestia hands a module, add-on or built-in (types.ts), made from its
// own parts: the one place a module's calls meet the core (ADR 0070).

export function createModuleHost(): ModuleHost {
  const forge = forgeAdapter();
  const heavyQueue = heavyQueueReader();
  return {
    version: MODULE_HOST_VERSION,
    stateDir: STATE_DIR,
    locale: currentLocale,
    projects: {
      exists: async (id) => (await getProject(id)) !== undefined,
      list: async () => (await listProjects()).map(({ id, name }) => ({ id, name })),
      async folders(id) {
        const project = await getProject(id);
        if (!project) return null;
        return projectFolders(project).map((folder) => folder.path);
      },
      ofFolder: async (folder) => projectOfFolder(await listProjects(), folder)?.id ?? null,
      ofClone: async (folder) => projectOfClone(await listProjects(), folder, readRemotes),
      async identity(id) {
        const project = await getProject(id);
        const root = project && projectFolders(project)[0]?.path;
        return root ? repoIdentity(root) : null;
      },
    },
    peers: modulePeers,
    processors: { cli: assistCliProcessor, cliOn: moduleCliOn, cliAccount: moduleCliAccount },
    conversations: { ...moduleConversations(), places: conversationPlaces },
    dialogue: moduleDialogue,
    installId: stateDirInstallId,
    assist: moduleAssist,
    sessions: { ...createModuleSessions(), start: moduleSessionStart, spawnedWork: readSpawnedWork },
    auth: {
      isLogin: isLoginRequest,
      requireLogin,
      permissionModeAllowed,
      account: sessionAccountForRequest,
      reportedFrom: (req) => reporterOf(req)?.host ?? null,
      granter: granterForRequest,
      source: loginSource,
      lockout: { locked: isLoginLocked, failed: recordLoginFailure },
      bearerToken: (req) => bearerToken(req.headers) ?? null,
      verifyPassword: async (req, password) => {
        const account = sessionAccountForRequest(req);
        if (!account) return false;
        const verified = await verifyCredentials(account.username, password);
        return verified !== null && verified.username === account.username;
      },
    },
    pairing: {
      issue: issuePairingCode,
      status: pairingStatus,
      cancel: cancelPairingCode,
      revoke: revokePairing,
      persistRevocations: persistSessionRevocations,
      ttlMs: PAIRING_CODE_TTL_MS,
      backendUrl: pairBackendUrl,
      joining: joiningSwitch(),
    },
    // A module's codes are its own contract's; the body is Hestia's.
    http: { sendError: (res, status, code, message, params) => sendError(res, status, code as ErrorCode, message, params) },
    sessionCli: moduleSessionCli,
    firstMessage: createFirstMessage({ readScreen, answerScreen, checkDelivered }),
    streams: { open: openSse },
    push: { send: (message, notice) => push.sendToAll(message, notice) },
    platform: {
      metrics: () => hostPlatform().metrics,
      software: () => hostPlatform().software,
      run: runCommand,
      mountRoots: (home, user) => hostPlatform().places.mountRoots(home, user),
      serviceLogFile: () => hostPlatform().service.logFile(installedServiceName(process.env)),
      processes: () => hostPlatform().processes.list(),
      listening: () => hostPlatform().listening,
    },
    service: { pid: process.pid, port: PORT, webFrontend: listedWebFrontend(process.env.CORS_ALLOWED_ORIGINS) },
    runtimes: {
      processNames: () => runtimeDrivers().flatMap((driver) => driver.processIdentity.commands),
      accountHome(provider) {
        const driver = accountHomeRuntimeFor(provider);
        return driver?.accountHome ? { runtimeId: driver.runtimeId, conversationSubdir: driver.accountHome.conversationSubdir } : null;
      },
      accountHomeProviders: () => runtimeDrivers().filter((driver) => driver.accountHome).map((driver) => ({ id: driver.provider, label: driver.label })),
      codeLogin: (provider) => !!accountRuntimeFor(provider)?.accountStatus?.login,
    },
    accounts: {
      accountId: accountIdFor,
      launchProfileId: launchProfileIdFor,
      native: () => nativeProfiles().map((entry) => ({
        accountId: accountIdFor(NATIVE_SOURCE, entry.provider, NATIVE_ACCOUNT_NAME), launchProfileId: entry.id, provider: entry.provider,
        name: NATIVE_ACCOUNT_NAME, label: launchOptionOf(entry).label, executable: entry.executable,
        defaultCommand: runtimeDrivers().find((driver) => driver.runtimeId === entry.runtimeId)!.nativeProfile.defaultExecutable,
      })),
      list: (refresh = false) => listSourceAccounts(refresh),
      manageable: manageableSources,
      sourceError: (code, kind) => new AccountSourceError(code, kind),
      sourceErrorOf: (error) => (error instanceof AccountSourceError ? { code: error.code, kind: error.kind } : null),
      refreshAfterLogin: async (accountId) => { await refreshAfterLogin(accountId); },
      logins: async () => (await listAccounts()).accounts.map((account) => ({ id: account.id, provider: account.provider, launch: account.launch, env: loginEnv(account) })),
      launchProfiles: async () => (await getLaunchProfileCatalog()).profiles.map((profile) => ({ id: profile.id, label: profile.label, accountId: accountOfProfile(profile) })),
      quota: {
        remaining: accountRemainingPercent,
        refresh: async () => { await requestRefresh(false); },
        recordLimit: (accountId, until) => accountLimits.record(accountId, until),
        limitedUntil: (accountId) => accountLimits.limitedUntil(accountId),
      },
    },
    files: {
      deniedTier,
      deniedIdentityTier,
      refreshAccountHomes: async () => { await refreshAccountHomes(); },
      ensureReadable: (target) => protectedFolders().ensure(target),
      guardedFolderOf: (target) => protectedFolders().folderOf(target),
      pendingFolder: (error) => (error instanceof PermissionPending ? error.folder : null),
      mkdirPrivate,
      writePrivate: writePrivateFile,
      scopeRoots: readScopeRoots,
      createFolder: (parent, name) => createFolder(parent, name),
      createFolderRefusalOf: (error) => (error instanceof CreateFolderError ? { code: error.code, asked: error.asked, reason: error.reason, tier: error.tier } : null),
      folderMarks: (listed, folders) => folderMarker().marks(listed, folders),
    },
    git: {
      async listFiles(folder) {
        try {
          const out = await git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', '.']);
          return out.split('\0').filter(Boolean);
        } catch (error) {
          if (error instanceof GitError && error.kind === 'not_repo') return null;
          throw error;
        }
      },
      workingState: folderWorkingState,
      remotes: readRemotes,
      changedFiles: changedFilesOf,
      commitSubjects,
      commitsSince,
      commitIn,
      defaultBranch: (folder) => defaultBranch(folder).catch(() => null),
      mergedPullRequests,
      mergeCommits,
      landing: { landedIn, contains, has: hasChange, branchFiles, branchCommits },
    },
    workflows: { of: workflowReader() },
    // The host's deploy tool (ADR 0132): rollout's history, the one way dev is deployed (2026-12-21).
    deploys: rolloutDeploys(API_DIR),
    ...(forge ? { pullRequests: { checks: forge.checks, find: forge.find, rearm: forge.rearm, rerun: forge.rerun, disableAuto: forge.disableAuto } } : {}),
    jobs: { running: async (withinHours) => (await heavyQueue(withinHours)).running, queue: heavyQueue },
    approvals: {
      async approve(commit, folder) {
        const approve = findApprove();
        if (!approve) return 'unavailable';
        // In the repo's main checkout, so a worktree parked since is approved too (ADR 0107).
        return approveInRepo(approve, commit, folder, async () => (await listProjects()).flatMap((project) => projectFolders(project).map((folder) => folder.path)));
      },
    },
    hostHealth: {
      async needsHuman() {
        const fleet = findQueueTool('fleet');
        if (!fleet) return null;
        const fleetFolder = path.dirname(await realpath(fleet).catch(() => fleet));
        return { ...(await fleetHealth(fleet)), fleetFolder };
      },
    },
    tickets: { project: ticketProjectOf, session: ticketSessionOf, lookFacts: ticketLookFactsOf, ofPullRequest: ticketsOfPullRequestOf, seen: ticketsSeenOf, about: ticketsAboutOf, passed: ticketsPassedTo, parkedWorktrees: parkedWorktreesOf, open: openTicketsOf, report: systemReportTo },
    worktrees: moduleWorktrees,
    forks: moduleForks,
    delegations: moduleDelegations,
    admission: { register: (resource) => hostAdmission.register(resource) },
    schedule: { every: (pass) => hostScheduler.every(pass) },
    signals: { on: onSignal },
    paths: { home: HOME, uploads: UPLOADS_DIR, userBin: USER_BIN_DIR, command: COMMAND_NAME, onRelocate: (owner) => relocation.register(owner), moving: (p) => relocation.moving(p) },
    attachments: { inText: attachmentsInText },
    relocation: {
      planMove: (raw) => folderMover.plan(raw),
      move: (raw) => folderMover.move(raw),
      retryMove: (id) => folderMover.retry(id),
      plan: (move) => relocation.plan(move),
      run: (move, before) => relocation.run(move, before),
      retry: (id) => relocation.retry(id),
      busy: sessionsBusyIn,
      ownFolders,
    },
    load: {
      onPollTick(listener) {
        const heard = (message: unknown) => {
          const { ms, sessions, busy, viewed, terminalViews } = message as PollTickMeasure;
          listener(ms, sessions, busy === undefined || viewed === undefined || terminalViews === undefined ? undefined : { busy, viewed, terminalViews });
        };
        subscribe(POLL_TICK_CHANNEL, heard);
        return () => { unsubscribe(POLL_TICK_CHANNEL, heard); };
      },
      pace: pollPace,
      setPace: setPollPace,
      maxPace: MAX_POLL_PACE,
      transcripts: () => { const { bytesParsed, cachedBytes } = transcriptReadStats(); return { bytesParsed, cachedBytes }; },
    },
    tmux: {
      // The module port keeps its older words (socket: the multiplexer's server).
      own: async () => (await listOwnSessions()).map(({ server, ...session }) => ({ ...session, socket: server })),
      sessionNames: async () => (await listAllSessions()).map((session) => ({ id: session.id, tmuxName: session.tmuxName })),
      isShell: (command) => isShellCommand(command),
      kill: (name, socket) => closeOwnSession(name, socket),
    },
    programs: {
      env: () => childEnv(),
      onPath: (command) => commandOnPath(command),
      find: async (name, alsoIn = []) => findProgram(name, [probePath(), ...alsoIn].join(path.delimiter)),
    },
  };
}
