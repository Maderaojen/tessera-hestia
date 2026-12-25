import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerAccountSource } from '../accounts/registry.js';
import { addOutsideFileRefs } from '../files/outside-refs.js';
import { addWorktreeOwner } from '../sync/worktree-owners.js';
import { addSendTaker } from '../sync/sendTakers.js';
import { addTicketProjects } from './ticket-projects.js';
import { addTicketSessions } from './ticket-sessions.js';
import { addTicketLooks, addTicketPasses } from './ticket-looks.js';
import { addTicketDeliveries } from './ticket-deliveries.js';
import { addOpenTickets } from './open-tickets.js';
import { addParkedWorktrees } from './parked-worktrees.js';
import { addSystemReports } from './system-reports.js';
import { addSessionRelay } from './session-relays.js';
import { addStreamEvents } from '../streams/included-events.js';
import { addConversationRecaps } from './conversation-recaps.js';
import { addLaunchSettings } from '../runtimes/launch-settings.js';
import type { HestiaModule, ModuleHost } from './types.js';

// Finds the optional modules (types.ts) at startup. Each folder under
// api/modules/ is one: its index.js when built (dist/modules/<name>/), its
// index.ts when run from source (tsx, vitest). No folder, no modules — a
// build without them is a whole Hestia. A module that fails to load is
// logged and left out; Hestia starts either way.

/** api/modules from source (src/module-host), api/dist/modules once built (dist/src/module-host). */
export const MODULES_DIR = fileURLToPath(new URL('../../modules/', import.meta.url));

function entryOf(folder: string): string | null {
  for (const name of ['index.js', 'index.ts']) {
    const file = path.join(folder, name);
    if (existsSync(file)) return file;
  }
  return null;
}

function checkModule(value: unknown): string | null {
  if (!value || typeof value !== 'object') return 'the factory returned no module';
  const candidate = value as Partial<HestiaModule>;
  if (typeof candidate.id !== 'string' || !candidate.id) return 'the module has no id';
  if (!Array.isArray(candidate.capabilities) || !candidate.capabilities.every((c) => typeof c === 'string')) return 'capabilities is not a list of strings';
  if (!Array.isArray(candidate.routes)) return 'routes is not a list';
  return null;
}

export async function loadModules(host: ModuleHost, dir: string = MODULES_DIR): Promise<HestiaModule[]> {
  let folders: string[];
  try {
    folders = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    folders = [];
  }
  const loaded: HestiaModule[] = [];
  for (const name of folders) {
    const folder = path.join(dir, name);
    const entry = entryOf(folder);
    if (!entry) continue;
    try {
      const imported = (await import(pathToFileURL(entry).href)) as { default?: unknown };
      if (typeof imported.default !== 'function') throw new Error('its default export is not a function');
      const made: unknown = await (imported.default as (host: ModuleHost) => unknown)(host);
      const problem = checkModule(made);
      if (problem) throw new Error(problem);
      const module = made as HestiaModule;
      if (loaded.some((other) => other.id === module.id)) throw new Error(`another module already has the id "${module.id}"`);
      loaded.push(module);
    } catch (err) {
      console.error(`[modules] not loaded: ${folder}`, err);
    }
  }
  if (loaded.length) console.log(`[modules] loaded: ${loaded.map((module) => module.id).join(', ')}`);
  else console.log(`[modules] none (${dir})`);
  return loaded;
}

/** Starts each module's background work; one failing doesn't stop the others. */
export function startModules(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    try {
      module.start?.();
    } catch (err) {
      console.error(`[modules] ${module.id} failed to start`, err);
    }
  }
}

/** Registers the account sources the modules provide; one refused doesn't stop the others. */
export function registerModuleAccountSources(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    for (const source of module.accountSources ?? []) {
      try {
        registerAccountSource(source);
      } catch (err) {
        console.error(`[modules] ${module.id}: account source ${source.id} not registered`, err);
      }
    }
  }
}

/** Adds the settings the modules give each CLI's launches (types.ts cliSettings). */
export function registerModuleCliSettings(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    for (const [runtimeId, contribute] of Object.entries(module.cliSettings ?? {})) addLaunchSettings(runtimeId, contribute);
  }
}

/** Lets the modules answer which worktree they made for a session (types.ts sessionWorktree). */
export function registerModuleWorktreeOwners(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    if (module.sessionWorktree) addWorktreeOwner(module.sessionWorktree.bind(module));
  }
}

/** Lets the modules answer which project a ticket is in, which conversation it belongs to and which wait for a look, hear which were passed, answer which worktrees are parked, write other modules' reports as tickets, and keep the queue of Hestia's words to sessions (types.ts ticketProject, ticketSession, ticketLooks, ticketsPassed, parkedWorktrees, systemReport, sessionRelay). */
export function registerModuleTicketProjects(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    if (module.ticketProject) addTicketProjects(module.ticketProject.bind(module));
    if (module.ticketSession) addTicketSessions(module.ticketSession.bind(module));
    if (module.ticketLooks) addTicketLooks(module.ticketLooks.bind(module));
    if (module.ticketsPassed) addTicketPasses(module.ticketsPassed.bind(module));
    if (module.parkedWorktrees) addParkedWorktrees(module.parkedWorktrees.bind(module));
    if (module.openTickets) addOpenTickets(module.openTickets.bind(module));
    // Another module's report of a problem in Hestia itself, as a ticket (system-reports.ts).
    if (module.systemReport) addSystemReports(module.systemReport.bind(module));
    // The queue Hestia's own words to a session go through (session-relays.ts).
    if (module.sessionRelay) addSessionRelay(module.sessionRelay);
    // The dev deploy timeline's: which tickets a pull request carried, what they are, what was said 沒問題 (ticket-deliveries.ts).
    addTicketDeliveries({
      ...(module.ticketsOfPullRequest ? { ticketsOfPullRequest: module.ticketsOfPullRequest.bind(module) } : {}),
      ...(module.ticketsAbout ? { ticketsAbout: module.ticketsAbout.bind(module) } : {}),
      ...(module.ticketsSeen ? { ticketsSeen: module.ticketsSeen.bind(module) } : {}),
    });
  }
}

/** Lets the modules answer for chat file links outside a session's folders (types.ts fileRefs). */
export function registerModuleFileRefs(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    if (module.fileRefs) addOutsideFileRefs(module.fileRefs.bind(module));
  }
}

/** Offers the modules the app's sends before they are typed into the CLI (types.ts takeSend). */
export function registerModuleSendTakers(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    if (module.takeSend) addSendTaker(module.id, module.takeSend.bind(module));
  }
}

/** Adds the events the modules add to the session streams (types.ts streamEvents). */
export function registerModuleStreamEvents(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    for (const events of module.streamEvents ?? []) addStreamEvents(events);
  }
}

/** Lets the recap module say where a conversation's recap is (types.ts conversationRecaps). */
export function registerModuleConversationRecaps(modules: readonly HestiaModule[]): void {
  for (const module of modules) {
    if (module.conversationRecaps) addConversationRecaps(module.conversationRecaps);
  }
}
