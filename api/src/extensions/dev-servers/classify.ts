import type { DevServerExposure, DevServerPort } from '../../contract/devServers.js';
import type { ListeningSocket, ProcessEntry } from '../../module-host/types.js';
import { knownServiceOf, type KnownService } from './known-services.js';

// Sorting the listeners into the tiers.
// Pure: the readers (scan.ts) hand in the machine's sockets, process
// table and the sessions' panes. Order matters, and is the spec's:
//   1. this backend itself, an AI CLI's own port → hidden (known);
//   2. descends from a session's pane → tier 1 (`session`);
//   3. another user's or root's → hidden (foreign);
//   4. the rest are `candidates`: scan.ts matches them to the records
//      (adopted ones, or a tier-1 one whose session pane is gone), then
//      drops known services (known-services.ts) and those not HTTP.

/** One listening process, its sockets grouped. */
export type Listener = {
  pid: number;
  /** The process table's name (full), else the listing's. */
  program: string | null;
  /** Its command line from the process table. */
  command: string | null;
  uid: number | null;
  ports: DevServerPort[];
};

/** Where a tier-1 listener came from: the session whose pane it descends from, and the agent between them. */
export type SessionOrigin = { sessionId: string; agent: string | null };

export type Classified = {
  session: { listener: Listener; origin: SessionOrigin }[];
  candidates: Listener[];
  hidden: { foreign: number; known: number };
};

export type ClassifyInput = {
  sockets: readonly ListeningSocket[];
  processes: readonly ProcessEntry[];
  /** Pane root pid → session id (ModuleHost sessions.panes). */
  panes: ReadonlyMap<number, string>;
  /** This backend's pid and port. */
  self: { pid: number; port: number };
  /** The user the backend runs as; null where unknown (everything counts as its). */
  uid: number | null;
  /** The AI CLIs' process names (ModuleHost runtimes.processNames). */
  aiNames: readonly string[];
  knownServices?: readonly KnownService[];
};

const MAX_DEPTH = 64;

export function exposureOf(address: string, iface: string | null): DevServerExposure {
  if (iface === 'lo' || iface === 'lo0' || address.startsWith('127.') || address === '::1' || address === '::ffff:127.0.0.1') return 'loopback';
  if (address === '*' || address === '0.0.0.0' || address === '::') return 'all';
  return 'address';
}

/** The sockets by process; those with no process (another user's) apart, one per port. */
export function groupSockets(sockets: readonly ListeningSocket[], processes: ReadonlyMap<number, ProcessEntry>): { listeners: Listener[]; unnamed: number } {
  const byPid = new Map<number, Listener>();
  const unnamed = new Set<string>();
  for (const socket of sockets) {
    if (socket.pid === null) { unnamed.add(`${socket.address}:${socket.port}`); continue; }
    let listener = byPid.get(socket.pid);
    if (!listener) {
      const entry = processes.get(socket.pid);
      listener = { pid: socket.pid, program: entry?.comm || socket.command, command: entry?.args || null, uid: socket.uid, ports: [] };
      byPid.set(socket.pid, listener);
    }
    if (!listener.ports.some((port) => port.port === socket.port && port.address === socket.address)) {
      listener.ports.push({ port: socket.port, address: socket.address, exposure: exposureOf(socket.address, socket.interface) });
    }
  }
  for (const listener of byPid.values()) listener.ports.sort((a, b) => a.port - b.port || a.address.localeCompare(b.address));
  return { listeners: [...byPid.values()].sort((a, b) => (a.ports[0]?.port ?? 0) - (b.ports[0]?.port ?? 0)), unnamed: unnamed.size };
}

/**
 * The session whose pane `pid` runs under, walking up its parents, and the
 * first AI CLI met on the way (not counting the listener itself): an agent
 * of the session started it. Null when no pane is an ancestor (a server
 * started elsewhere, or one whose parent exited and left it to init).
 */
export function sessionOrigin(pid: number, processes: ReadonlyMap<number, ProcessEntry>, panes: ReadonlyMap<number, string>, aiNames: ReadonlySet<string>): SessionOrigin | null {
  let current = pid;
  let agent: string | null = null;
  for (let depth = 0; depth < MAX_DEPTH && current > 1; depth += 1) {
    const sessionId = panes.get(current);
    if (sessionId) return { sessionId, agent };
    const entry = processes.get(current);
    if (!entry) return null;
    if (current !== pid && agent === null && aiNames.has(entry.comm)) agent = entry.comm;
    if (entry.ppid === current) return null;
    current = entry.ppid;
  }
  return null;
}

export function classify(input: ClassifyInput): Classified {
  const processes = new Map(input.processes.map((entry) => [entry.pid, entry]));
  const aiNames = new Set(input.aiNames);
  const { listeners, unnamed } = groupSockets(input.sockets, processes);
  const result: Classified = { session: [], candidates: [], hidden: { foreign: unnamed, known: 0 } };
  for (const listener of listeners) {
    const ports = listener.ports.map((port) => port.port);
    if (listener.pid === input.self.pid || ports.includes(input.self.port) || (listener.program && aiNames.has(listener.program))) {
      result.hidden.known += 1;
      continue;
    }
    const origin = sessionOrigin(listener.pid, processes, input.panes, aiNames);
    if (origin) { result.session.push({ listener, origin }); continue; }
    if (input.uid !== null && listener.uid !== null && listener.uid !== input.uid) { result.hidden.foreign += 1; continue; }
    result.candidates.push(listener);
  }
  return result;
}

/** Whether a leftover listener is a known service (known-services.ts). */
export function isKnownService(listener: Listener, table?: readonly KnownService[]): boolean {
  return knownServiceOf(listener.program, listener.ports.map((port) => port.port), table) !== null;
}
