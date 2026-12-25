import { stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  ExternalConversation, ExternalPane, ExternalPaneActivity, ExternalPaneConversation, ExternalPaneKind, ExternalPaneRef,
  ExternalProjectSuggestion, ExternalTmuxErrorCode,
} from '../contract/externalTmux.js';
import type { PermissionMode } from '../contract/permissions.js';
import type { ProcessEntry } from '../host-platform/types.js';
import { UUID_SHAPE } from '../records/ids.js';
import type { LaunchProfile } from '../runtimes/launch-profile.js';
import { projectsOfFolder, type ProjectFoldersLike } from '../contract/projectFolders.js';
import type { RuntimeId } from '../runtimes/index.js';
import { screenBlocksInput } from '../runtimes/launch-screen-policy.js';
import { describeConversation, homesFor } from '../runtimes/move-in.js';
import { isShownScreen, readLaunchScreen } from '../runtimes/launch-screen.js';
import type { MoveInStrategy, OutsideHome, OutsideIdentity, RuntimeDriver } from '../runtimes/types.js';

export type ResumeStrategy = Extract<MoveInStrategy, { kind: 'resume' }>;
export { describeConversation };
import type { ManagedSession } from '../records/types.js';
import { NoServerError, type ExternalServer, type ExternalTmuxRun } from './servers.js';

// What a tmux outside Hestia is running, pane by pane: read-only. The
// list is only made when someone opens it (GET /external-tmux), never by
// the poller.

/** What the scan needs from the rest of Hestia (index.ts wires the real ones; tests fake them). */
export type ScanDeps = {
  run: ExternalTmuxRun;
  servers(): Promise<ExternalServer[]>;
  processes(): Promise<ProcessEntry[]>;
  paneCommand(reported: string, panePid: number | null): Promise<string>;
  drivers(): RuntimeDriver[];
  profiles(): Promise<LaunchProfile[]>;
  sessions(): Promise<ManagedSession[]>;
  projects(): Promise<(ProjectFoldersLike & { name: string })[]>;
  permissionMode(runtimeId: RuntimeId): Promise<PermissionMode | null>;
  // This install's session-name prefix, for the names its own registry doesn't hold.
  ownTmuxNames(): Promise<ReadonlySet<string>>;
};

/** A pane as the move needs it: what the list showed, plus what stays on the host. */
export type ScannedPane = {
  pane: ExternalPane;
  socketPath: string;
  cliPid: number | null;
  driver: RuntimeDriver | null;
  // The CLI's move-in strategy, when its conversations can be continued.
  strategy: ResumeStrategy | null;
  homes: OutsideHome[];
  identity: OutsideIdentity | null;
  // Where the conversation was recorded (the CLI's own record), else the pane's folder.
  conversationCwd: string;
};

// A Hestia session name of any channel or older prefix: `hestia…-<uuid>`.
const OWN_SESSION_NAME_SHAPE = /^hestia[A-Za-z0-9_-]*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isHestiaSessionName(name: string, own: ReadonlySet<string> = new Set()): boolean {
  if (own.has(name)) return true;
  const match = OWN_SESSION_NAME_SHAPE.exec(name);
  return !!match && UUID_SHAPE.test(match[1]!);
}

// A separator no tmux name or path holds in practice; tmux prints a tab as
// `_` without a UTF-8 locale (tmux.ts readPane), so a printable one.
const SEP = '|:hx:|';
const FIELDS = [
  'session_name', 'session_attached', 'window_index', 'window_name', 'pane_index', 'pane_id', 'pane_pid',
  'pane_current_command', 'pane_current_path', 'window_panes', 'session_windows',
] as const;
export const LIST_PANES_FORMAT = FIELDS.map((field) => `#{${field}}`).join(SEP);

export type RawPane = {
  tmuxSession: string; attached: boolean; windowIndex: number; windowName: string; paneIndex: number; paneId: string;
  panePid: number | null; reported: string; cwd: string; panesInWindow: number; windowsInSession: number;
};

export function parseListPanes(out: string): RawPane[] {
  const panes: RawPane[] = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split(SEP);
    if (parts.length !== FIELDS.length) continue;
    const [session, attached, windowIndex, windowName, paneIndex, paneId, panePid, reported, cwd, panes_, windows] = parts as [string, ...string[]];
    if (!/^%\d+$/.test(paneId!)) continue;
    const pid = Number(panePid);
    panes.push({
      tmuxSession: session,
      attached: Number(attached) > 0,
      windowIndex: Number(windowIndex),
      windowName: windowName!,
      paneIndex: Number(paneIndex),
      paneId: paneId!,
      panePid: Number.isSafeInteger(pid) && pid > 1 ? pid : null,
      reported: reported!.trim(),
      cwd: cwd!,
      panesInWindow: Number(panes_) || 1,
      windowsInSession: Number(windows) || 1,
    });
  }
  return panes;
}

const SHELLS = new Set(['bash', 'zsh', 'sh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'nu', 'elvish', 'xonsh']);

export function isShellCommand(command: string): boolean {
  return SHELLS.has(command.replace(/^-/, ''));
}

const KIND_OF: Partial<Record<RuntimeId, ExternalPaneKind>> = {
  'claude-code': 'claude', 'codex-cli': 'codex', agy: 'agy',
};

function descendantsOf(rows: readonly ProcessEntry[], root: number): ProcessEntry[] {
  const ids = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) if (ids.has(row.ppid) && !ids.has(row.pid)) { ids.add(row.pid); grew = true; }
  }
  return rows.filter((row) => ids.has(row.pid) && row.pid !== root);
}

/** The CLI running in the foreground of a pane, and its one process, if it is one Hestia knows. */
export function paneRuntime(
  drivers: readonly RuntimeDriver[], foreground: string, panePid: number | null, rows: readonly ProcessEntry[],
): { driver: RuntimeDriver; pid: number | null; args: string } | null {
  for (const driver of drivers) {
    const { commands, wrappers } = driver.processIdentity;
    if (!commands.includes(foreground) && !wrappers.includes(foreground)) continue;
    const own = panePid === null ? [] : descendantsOf(rows, panePid).filter((row) => commands.includes(row.comm));
    // The CLI's own process, when there is exactly one (Claude's tools run as its children, but not as `claude`).
    if (own.length === 1) return { driver, pid: own[0]!.pid, args: own[0]!.args };
    if (commands.includes(foreground)) return { driver, pid: null, args: '' };
  }
  return null;
}

/** The flags on a CLI's command line that decided its permissions (they don't carry over to Hestia's launch). */
export function permissionFlagsIn(args: string, driver: RuntimeDriver): string[] {
  const known = driver.permissionConflicts?.always ?? [];
  const tokens = args.split(/\s+/).slice(1);
  return [...new Set(tokens.filter((token) => known.some((flag) => token === flag || token.startsWith(`${flag}=`))).map((token) => token.split('=')[0]!))];
}

/** Whether the CLI can be asked to exit now: idle at an empty input box, read off the screen and its transcript. */
export async function readActivity(
  driver: RuntimeDriver, plain: string, ansi: string, transcript: string | null,
): Promise<ExternalPaneActivity> {
  if (driver.paneShowsBusy?.(plain)) return 'replying';
  if (driver.paneShowsPermissionPrompt?.(plain)) return 'waiting';
  // A launch screen (ADR 0046) waits on someone; once updated, the CLI has quit.
  const launchScreen = readLaunchScreen(driver, plain);
  if (isShownScreen(launchScreen) && screenBlocksInput(launchScreen.kind)) return 'waiting';
  if (transcript && driver.openTurnAtEnd && await driver.openTurnAtEnd(transcript).catch(() => null)) return 'replying';
  if (!driver.readInputReady?.(plain)) return 'unknown';
  const empty = driver.moveIn?.kind === 'resume' ? driver.moveIn.inputEmpty(ansi) : null;
  return empty === true ? 'ready' : empty === false ? 'input' : 'unknown';
}

export function suggestProject(projects: readonly (ProjectFoldersLike & { name: string })[], cwd: string): ExternalProjectSuggestion {
  const matches = projectsOfFolder(projects, cwd);
  if (matches.length === 1) return { kind: 'existing', projectId: matches[0]!.id, name: matches[0]!.name };
  if (matches.length > 1) return { kind: 'choose', options: matches.map((project) => ({ projectId: project.id, name: project.name })) };
  return { kind: 'new', name: path.basename(cwd) || cwd };
}

function conversationView(identity: OutsideIdentity | null, described: Map<string, ExternalConversation>): ExternalPaneConversation | null {
  if (!identity) return null;
  if (identity.status === 'resolved') return { status: 'resolved', conversation: described.get(identity.conversation.providerSessionId)! };
  if (!identity.candidates.length) return { status: 'none' };
  return { status: 'candidates', candidates: identity.candidates.map((candidate) => described.get(candidate.providerSessionId)!) };
}

async function capture(run: ExternalTmuxRun, socketPath: string, paneId: string, ansi: boolean): Promise<string> {
  return run(socketPath, ['capture-pane', '-p', ...(ansi ? ['-e'] : []), '-t', paneId]).catch(() => '');
}

type Context = {
  rows: ProcessEntry[]; profiles: LaunchProfile[]; sessions: ManagedSession[];
  projects: Awaited<ReturnType<ScanDeps['projects']>>; modes: Map<RuntimeId, PermissionMode | null>;
};

async function scanPane(deps: ScanDeps, server: ExternalServer, raw: RawPane, context: Context): Promise<ScannedPane> {
  const foreground = await deps.paneCommand(raw.reported, raw.panePid).catch(() => raw.reported);
  const found = paneRuntime(deps.drivers(), foreground, raw.panePid, context.rows);
  const driver = found?.driver ?? null;
  const kind: ExternalPaneKind = driver ? (KIND_OF[driver.runtimeId] ?? 'other') : isShellCommand(foreground) ? 'shell' : 'other';
  const adoptedFrom = context.sessions.find((session) => session.adoptedFrom?.server === server.name
    && session.adoptedFrom.paneId === raw.paneId && session.adoptedFrom.panePid === raw.panePid);
  const base = {
    server: server.name, paneId: raw.paneId, panePid: raw.panePid ?? 0,
    tmuxSession: raw.tmuxSession, window: { index: raw.windowIndex, name: raw.windowName }, paneIndex: raw.paneIndex,
    attached: raw.attached, panesInWindow: raw.panesInWindow, windowsInSession: raw.windowsInSession,
    cwd: raw.cwd, command: foreground, kind, runtimeId: driver?.runtimeId ?? null,
    adoptedInto: adoptedFrom ? { sessionId: adoptedFrom.id } : null,
  };
  if (!driver) {
    return {
      pane: {
        ...base, activity: null, conversation: null, account: null, adopt: { ok: false, code: 'adopt_not_supported' },
        permissionFlags: [], permissionMode: null, projectSuggestion: suggestProject(context.projects, raw.cwd),
      },
      socketPath: server.socketPath, cliPid: null, driver: null, strategy: null, homes: [], identity: null, conversationCwd: raw.cwd,
    };
  }
  const homes = homesFor(driver, context.profiles);
  const strategy = driver.moveIn?.kind === 'resume' && driver.resume.kind === 'in_place' && driver.buildResume ? driver.moveIn : null;
  const supported = !!strategy;
  const identity = strategy && found?.pid && homes.length
    ? await strategy.findConversation({ pid: found.pid, paneId: raw.paneId, cwd: raw.cwd, args: found.args, homes }).catch(() => null)
    : null;
  const refs = identity?.status === 'resolved' ? [identity.conversation] : identity?.candidates ?? [];
  const described = new Map<string, ExternalConversation>();
  for (const ref of refs) {
    const holder = found?.pid
      ? await strategy!.releaseCheck.holder({ providerSessionId: ref.providerSessionId, homes, exceptPid: found.pid }).catch(() => null)
      : null;
    // A holder the resume goes through (Codex's daemon) doesn't stand in the way.
    const through = strategy!.resumeLaunch(holder);
    const heldElsewhere = holder === null ? null : holder === 'other' || (holder === 'daemon' && through !== 'daemon');
    described.set(ref.providerSessionId, { ...await describeConversation(driver, ref), heldElsewhere, resumeThrough: through });
  }
  const conversationCwd = identity?.status === 'resolved' ? identity.cwd : raw.cwd;
  const [plain, ansi] = await Promise.all([capture(deps.run, server.socketPath, raw.paneId, false), capture(deps.run, server.socketPath, raw.paneId, true)]);
  const transcript = identity?.status === 'resolved' ? identity.conversation.file : null;
  const activity = await readActivity(driver, plain, ansi, transcript);
  const backgroundWork = strategy?.backgroundWork && found?.pid
    ? await strategy.backgroundWork({ pid: found.pid, homes, paneText: plain }).catch(() => null)
    : null;
  const profileId = refs[0]?.profileId ?? null;
  const profile = profileId ? context.profiles.find((candidate) => candidate.id === profileId) : undefined;
  const cwdThere = await stat(conversationCwd).then((s) => s.isDirectory(), () => false);
  let code: ExternalTmuxErrorCode | null = null;
  if (!supported) code = 'adopt_not_supported';
  else if (!homes.length) code = 'adopt_profile_unknown';
  else if (!refs.length) code = 'adopt_conversation_unknown';
  else if (!cwdThere) code = 'adopt_cwd_missing';
  return {
    pane: {
      ...base,
      activity,
      conversation: supported ? conversationView(identity, described) ?? { status: 'none' } : null,
      account: profile ? { profileId: profile.id, label: profile.label } : null,
      adopt: code ? { ok: false, code } : { ok: true },
      backgroundWork,
      permissionFlags: found?.args ? permissionFlagsIn(found.args, driver) : [],
      permissionMode: context.modes.get(driver.runtimeId) ?? null,
      projectSuggestion: suggestProject(context.projects, conversationCwd),
    },
    socketPath: server.socketPath,
    cliPid: found?.pid ?? null,
    driver,
    strategy,
    homes,
    identity,
    conversationCwd,
  };
}

async function context(deps: ScanDeps): Promise<Context> {
  const [rows, profiles, sessions, projects] = await Promise.all([
    deps.processes().catch(() => []), deps.profiles(), deps.sessions(), deps.projects(),
  ]);
  const modes = new Map<RuntimeId, PermissionMode | null>();
  for (const driver of deps.drivers()) modes.set(driver.runtimeId, await deps.permissionMode(driver.runtimeId).catch(() => null));
  return { rows, profiles, sessions, projects, modes };
}

async function rawPanes(deps: ScanDeps, server: ExternalServer, own: ReadonlySet<string>): Promise<RawPane[]> {
  let out: string;
  try {
    out = await deps.run(server.socketPath, ['list-panes', '-a', '-F', LIST_PANES_FORMAT]);
  } catch (error) {
    if (!(error instanceof NoServerError)) console.warn(`[external-tmux] could not list the panes of tmux server ${server.name}`, (error as Error).message);
    return [];
  }
  return parseListPanes(out).filter((pane) => !isHestiaSessionName(pane.tmuxSession, own));
}

/** Every pane of every outside server, Hestia's own sessions left out. */
export async function scanAll(deps: ScanDeps): Promise<ScannedPane[]> {
  const [servers, own] = await Promise.all([deps.servers(), deps.ownTmuxNames()]);
  const found: { server: ExternalServer; raw: RawPane }[] = [];
  for (const server of servers) for (const raw of await rawPanes(deps, server, own)) found.push({ server, raw });
  if (!found.length) return [];
  const shared = await context(deps);
  const panes: ScannedPane[] = [];
  for (const { server, raw } of found) panes.push(await scanPane(deps, server, raw, shared));
  return panes;
}

/** One pane, looked up again by what a request names; null when it isn't there (or isn't the same process). */
export async function scanOne(deps: ScanDeps, server: ExternalServer, ref: ExternalPaneRef): Promise<ScannedPane | null> {
  const own = await deps.ownTmuxNames();
  const raw = (await rawPanes(deps, server, own)).find((pane) => pane.paneId === ref.paneId);
  if (!raw || raw.panePid !== ref.panePid) return null;
  return scanPane(deps, server, raw, await context(deps));
}

/** Whether a pane named in a request is one of Hestia's own sessions (any channel). */
export async function isHestiaPane(deps: ScanDeps, server: ExternalServer, paneId: string): Promise<boolean> {
  try {
    const name = (await deps.run(server.socketPath, ['display-message', '-p', '-t', paneId, '#{session_name}'])).trim();
    return isHestiaSessionName(name, await deps.ownTmuxNames());
  } catch {
    return false;
  }
}
