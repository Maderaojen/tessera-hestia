import os from 'node:os';
import { isLocalToolRequest } from '../auth/index.js';
import { TMUX_SOCKET } from '../config.js';
import { EXTERNAL_TMUX_CAPABILITY, EXTERNAL_TMUX_MODULE_ID } from '../contract/externalTmux.js';
import { hostPlatform } from '../host-platform/index.js';
import { getLaunchProfileCatalog } from '../launch-profiles/index.js';
import type { HestiaModule } from '../module-host/types.js';
import { permissionModes } from '../permission-modes/service.js';
import * as projectStore from '../project-store/index.js';
import * as registry from '../registry/index.js';
import { recordRequestEvent } from '../routes/session-event.js';
import { permissionModeRefusal, snapshotLaunchProfile } from '../runtimes/launch.js';
import { runtimeDrivers } from '../runtimes/index.js';
import { processAlive } from '../runtimes/claude-outside.js';
import { recordSessionEvent } from '../records/session-events.js';
import { createSession } from '../services/sessions.js';
import { continueConversation, type ResumeDeps } from '../services/transitions.js';
import { createAdoptions, type ContinueResult } from './adopt.js';
import { createExternalTmuxRouter } from './router.js';
import type { ScanDeps, ScannedPane } from './scan.js';
import { displayDir, listServers, resolveServer, runExternalTmux, socketDir } from './servers.js';

// Moving a tmux opened outside Hestia into it,
// as a built-in module: main.ts adds it, so its routes and capability come
// in the way the optional modules' do, and a client that doesn't see
// EXTERNAL_TMUX_CAPABILITY shows nothing of it. Taking it out is this
// folder, the line in main.ts, contract/externalTmux.ts, the runtimes'
// outsidePane and the app's features/external-tmux/.

const uid = () => process.getuid?.() ?? os.userInfo().uid;
const serverOpts = () => ({ dir: socketDir(process.env, uid()), uid: uid(), ownSocket: TMUX_SOCKET });

async function projectFor(choice: { projectId: string } | { projectName: string }): Promise<projectStore.Project | undefined> {
  if ('projectId' in choice) return choice.projectId === projectStore.INBOX_PROJECT_ID ? undefined : projectStore.getProject(choice.projectId);
  return projectStore.resolveOrCreateProjectByName(choice.projectName);
}

const scanDeps: ScanDeps = {
  run: runExternalTmux,
  servers: () => listServers(serverOpts()),
  processes: () => hostPlatform().processes.list(),
  paneCommand: (reported, panePid) => hostPlatform().processes.paneCommand(reported, panePid),
  drivers: runtimeDrivers,
  profiles: async () => (await getLaunchProfileCatalog()).profiles,
  sessions: () => registry.listSessions(),
  projects: () => projectStore.listProjects(),
  permissionMode: async (runtimeId) => {
    const resolved = await permissionModes.launchMode({ sessionId: null, runtimeId });
    return resolved.ok ? resolved.mode : null;
  },
  ownTmuxNames: async () => new Set((await registry.listAllSessions()).map((session) => session.tmuxName)),
};

async function continueInHestia(resumeDeps: ResumeDeps, { pane, ref, project: choice, attach }: Parameters<Parameters<typeof createAdoptions>[0]['continueInHestia']>[0]): Promise<ContinueResult> {
  const driver = pane.driver!;
  const profile = (await getLaunchProfileCatalog()).profiles.find((candidate) => candidate.id === ref.profileId);
  if (!profile) return { ok: false, sessionId: null, code: 'adopt_profile_unknown', message: 'the account is not one of the launch options', params: { cli: driver.label } };
  const project = await projectFor(choice);
  if (!project) return { ok: false, sessionId: null, code: 'project_not_found', message: 'project not found' };
  // Hestia's permission mode setting, as an ordinary launch takes it.
  const resolved = await permissionModes.launchMode({ sessionId: null, runtimeId: driver.runtimeId });
  let snapshot = snapshotLaunchProfile(driver, profile, resolved.ok ? resolved.mode : 'cli_default');
  if (permissionModeRefusal(driver, snapshot)) snapshot = snapshotLaunchProfile(driver, profile);
  // Through the CLI's own background server that holds the conversation (Codex's daemon).
  if (attach === 'daemon') snapshot = { ...snapshot, attach: 'daemon' };
  const sessionNumber = await projectStore.reserveSessionNumber(project.id);
  if (sessionNumber === undefined) return { ok: false, sessionId: null, code: 'project_not_found', message: 'project not found' };
  const turns = await driver.parseTurns(ref.file).catch(() => []);
  const session = await registry.createAdoptedSession({
    cwd: pane.conversationCwd,
    projectId: project.id,
    sessionNumber,
    provider: driver.provider,
    runtimeId: driver.runtimeId,
    launchProfile: snapshot,
    providerSessionId: ref.providerSessionId,
    transcriptFile: ref.file,
    turns,
    adoptedFrom: { server: pane.pane.server, tmuxSession: pane.pane.tmuxSession, paneId: pane.pane.paneId, panePid: pane.pane.panePid, at: new Date().toISOString() },
  });
  // Continued the way any ended session's conversation is (its active one).
  const result = await continueConversation(session.id, undefined, resumeDeps);
  await recordSessionEvent({
    sessionId: session.id, action: 'adopt', result: result.ok ? 'ok' : result.code, source: 'app',
    detail: { server: pane.pane.server, tmuxSession: pane.pane.tmuxSession, turns: turns.length },
  });
  return result.ok
    ? { ok: true, sessionId: session.id }
    : { ok: false, sessionId: session.id, code: result.code, message: result.error, ...(result.params ? { params: result.params as Record<string, string> } : {}) };
}

async function openHere({ pane, project: choice }: { pane: ScannedPane; project: { projectId: string } | { projectName: string } }) {
  const project = await projectFor(choice);
  if (!project) return { code: 'project_not_found' as const };
  const session = await createSession(pane.pane.cwd, project.id);
  return { sessionId: session.id };
}

// `resume`: what a resume may ask of continuity (the account's usage limit), from main.ts.
export function createExternalTmuxModule(resume: ResumeDeps = {}): HestiaModule {
  const adoptions = createAdoptions({
    scan: scanDeps,
    resolveServer: (name) => resolveServer(name, serverOpts()),
    alive: processAlive,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    continueInHestia: (input) => continueInHestia(resume, input),
  });
  const router = createExternalTmuxRouter({
    scan: scanDeps,
    adoptions,
    resolveServer: (name) => resolveServer(name, serverOpts()),
    socketDir: () => displayDir(serverOpts().dir),
    isLocalTool: isLocalToolRequest,
    openHere,
    record: recordRequestEvent,
    log: (line) => console.log(line),
  });
  return { id: EXTERNAL_TMUX_MODULE_ID, capabilities: [EXTERNAL_TMUX_CAPABILITY], routes: [{ path: '/external-tmux', router }] };
}
