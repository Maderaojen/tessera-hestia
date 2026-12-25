import type { JsonFileStore } from '@maderaojen/json-file-store';
import {
  DEV_SERVERS_VERSION, type AdoptDevServer, type DevServer, type DevServerOther, type DevServerPort, type DevServersReport, type DevServerUrl,
  type UpdateDevServer,
} from '../../contract/devServers.js';
import type { ListenerProcess, ListeningSockets, ProcessEntry } from '../../module-host/types.js';
import { oneAtATime } from '../../contract/oneAtATime.js';
import { classify, isKnownService, type Listener } from './classify.js';
import type { KnownService } from './known-services.js';
import { DevServerError } from './errors.js';
import { madeName, urlsOf } from './names.js';
import { cachedProbe, probeHttp, type Probe } from './probe.js';
import {
  newRecord, pruneRecords, recordMatches, refreshRecord, type DevServerRecord, type DevServersFile, type LiveProcess,
} from './store.js';
import { createTailnetShares, NO_TAILNET } from './tailnet-shares.js';
import type { TailscaleServe } from './tailscale-serve.js';

// One look at the host's dev servers:
// the listening sockets, the process table and the sessions' panes read
// together, sorted into the tiers (classify.ts), matched to the host's
// records (store.ts) and, for the leftovers, asked whether they speak HTTP
// (probe.ts). Only when someone asks: a look is kept LOOK_TTL_MS and two
// asking at once share it. The records are written one change at a time.

export const LOOK_TTL_MS = 3_000;

/** A session as the list names it. */
export type SessionInfo = { id: string; title: string; projectId: string; cwd: string };

/**
 * An extension point for reaching a server from elsewhere: given a running server, the addresses it
 * adds. The tailnet share is built in (`tailnet` below) and the SSH
 * forward is the Mac app's own; none uses this yet.
 */
export type DevServerAccessProvider = (server: DevServer) => DevServerUrl[];

export type DevServersDeps = {
  listening: () => ListeningSockets | null;
  processes: () => Promise<ProcessEntry[]>;
  panes: () => Promise<Map<number, string>>;
  sessions: () => Promise<SessionInfo[]>;
  projects: () => Promise<{ id: string; name: string }[]>;
  /** The project a folder belongs to (the projects' one rule, ModuleHost.projects.ofFolder), for the adopt form; null when none. */
  projectOfFolder: (folder: string) => Promise<string | null>;
  store: JsonFileStore<DevServersFile>;
  self: { pid: number; port: number };
  uid: number | null;
  aiNames: () => readonly string[];
  probe?: Probe;
  knownServices?: readonly KnownService[];
  accessProviders?: readonly DevServerAccessProvider[];
  /** 分享到 tailnet over the host's Tailscale (tailscale-serve.ts); absent: never offered. */
  tailnet?: TailscaleServe;
  now?: () => number;
  lookTtlMs?: number;
};

type Look = { at: number; report: DevServersReport; others: Map<string, { listener: Listener; details: ListenerProcess | undefined }> };

export function createDevServers(deps: DevServersDeps) {
  const now = deps.now ?? Date.now;
  const ttl = deps.lookTtlMs ?? LOOK_TTL_MS;
  const probe = cachedProbe(deps.probe ?? probeHttp, now);
  let kept: { at: number; value: Promise<Look> } | null = null;
  // The records' file, one change at a time.
  const serial = oneAtATime();

  const liveOf = (listener: Listener, details: ListenerProcess | undefined): LiveProcess & { command: string | null } => ({
    pid: listener.pid, startedAt: details?.startedAt ?? null, cwd: details?.cwd ?? null, program: listener.program, command: listener.command, ports: listener.ports,
  });

  const schemesOf = (pid: number, ports: readonly DevServerPort[]) => Promise.all(ports.map((port) => probe(pid, port)));

  // Its reconcile, remove and make change records: each only within `serial`.
  const shares = createTailnetShares({ tailnet: deps.tailnet, schemesOf, now });

  async function look(): Promise<Look> {
    const at = now();
    const readAt = new Date(at).toISOString();
    const lister = deps.listening();
    if (!lister) {
      return { at, others: new Map(), report: { version: DEV_SERVERS_VERSION, supported: false, servers: [], others: [], hidden: { foreign: 0, known: 0, notHttp: 0 }, projects: [], tailnet: NO_TAILNET, readAt } };
    }
    const [sockets, processes, panes, sessions, projects, tailnet] = await Promise.all([
      lister.list(), deps.processes(), deps.panes(), deps.sessions(), deps.projects(), shares.state(),
    ]);
    const sorted = classify({ sockets, processes, panes, self: deps.self, uid: deps.uid, aiNames: deps.aiNames(), knownServices: deps.knownServices });
    const details = await lister.details([...sorted.session.map((entry) => entry.listener.pid), ...sorted.candidates.map((listener) => listener.pid)]);
    const sessionById = new Map(sessions.map((session) => [session.id, session]));
    const projectName = new Map(projects.map((project) => [project.id, project.name]));
    const hidden = { ...sorted.hidden, notHttp: 0 };
    const otherListeners: { listener: Listener; details: ListenerProcess | undefined }[] = [];

    const { records, running } = await serial(async () => {
      const file = await deps.store.load();
      const claimed = new Map<string, Listener>();
      let changed = false;
      const claim = (live: LiveProcess & { command: string | null }, sessionId: string | null): DevServerRecord | undefined =>
        file.records.find((record) => !claimed.has(record.id) && recordMatches(record, live, sessionId));

      for (const { listener, origin } of sorted.session) {
        const live = liveOf(listener, details.get(listener.pid));
        const session = sessionById.get(origin.sessionId);
        const source = { sessionId: origin.sessionId, title: session?.title ?? '', projectId: session?.projectId ?? null, agent: origin.agent };
        let record = claim(live, origin.sessionId);
        if (!record) {
          record = newRecord('session', live, { source, projectId: session?.projectId ?? null }, readAt);
          file.records.push(record);
          changed = true;
        } else {
          changed = refreshRecord(record, live, readAt) || changed;
          if (record.tier === 'session' && session && JSON.stringify(record.source) !== JSON.stringify(source)) { record.source = source; changed = true; }
        }
        claimed.set(record.id, listener);
      }
      for (const listener of sorted.candidates) {
        const live = liveOf(listener, details.get(listener.pid));
        const record = claim(live, null);
        if (record) {
          changed = refreshRecord(record, live, readAt) || changed;
          claimed.set(record.id, listener);
        } else {
          otherListeners.push({ listener, details: details.get(listener.pid) });
        }
      }
      changed = pruneRecords(file, new Set(claimed.keys()), at) || changed;
      changed = await shares.reconcile(file.records) || changed;
      if (changed) await deps.store.save(file);
      return { records: file.records.map((record) => ({ ...record })), running: claimed };
    });

    // The leftovers: known services and what doesn't speak HTTP drop out.
    const others = new Map<string, { listener: Listener; details: ListenerProcess | undefined }>();
    const otherRows: DevServerOther[] = [];
    await Promise.all(otherListeners.map(async (entry) => {
      if (isKnownService(entry.listener, deps.knownServices)) { hidden.known += 1; return; }
      const schemes = await schemesOf(entry.listener.pid, entry.listener.ports);
      if (!schemes.some(Boolean)) { hidden.notHttp += 1; return; }
      const key = String(entry.listener.pid);
      const cwd = entry.details?.cwd ?? null;
      others.set(key, entry);
      otherRows.push({
        key, pid: entry.listener.pid, program: entry.listener.program, command: entry.listener.command, cwd, ports: entry.listener.ports,
        startedAt: entry.details?.startedAt ?? null, suggestedProjectId: cwd ? await deps.projectOfFolder(cwd) : null, urls: urlsOf(entry.listener.ports, schemes),
      });
    }));
    otherRows.sort((a, b) => (a.ports[0]?.port ?? 0) - (b.ports[0]?.port ?? 0));

    const servers = await Promise.all(records.map(async (record): Promise<DevServer> => {
      const listener = running.get(record.id);
      const session = record.source ? sessionById.get(record.source.sessionId) : undefined;
      const server: DevServer = {
        id: record.id,
        tier: record.tier,
        name: record.name ?? madeName(record.program, record.command, record.cwd, record.ports),
        named: record.name !== null,
        running: !!listener,
        pid: listener ? listener.pid : null,
        program: record.program,
        command: record.command,
        cwd: record.cwd,
        projectId: record.projectId,
        projectName: record.projectId ? projectName.get(record.projectId) ?? null : null,
        ports: record.ports,
        startedAt: record.startedAt,
        firstSeenAt: record.firstSeenAt,
        lastSeenAt: listener ? readAt : record.lastSeenAt,
        source: record.source
          ? { sessionId: record.source.sessionId, title: session?.title ?? record.source.title, projectId: record.source.projectId, alive: !!session, agent: record.source.agent }
          : null,
        ownSessionId: record.ownSessionId,
        urls: listener ? urlsOf(record.ports, await schemesOf(listener.pid, record.ports)) : [],
        share: record.share ? { url: record.share.url, port: record.share.port, httpsPort: record.share.httpsPort, createdAt: record.share.createdAt } : null,
      };
      if (listener && record.share) server.urls.push({ url: record.share.url, reach: 'tailnet' });
      if (listener) for (const provider of deps.accessProviders ?? []) server.urls.push(...provider(server));
      return server;
    }));
    servers.sort((a, b) => Number(b.running) - Number(a.running) || b.lastSeenAt.localeCompare(a.lastSeenAt) || a.name.localeCompare(b.name));
    return { at, others, report: { version: DEV_SERVERS_VERSION, supported: true, servers, others: otherRows, hidden, projects: projects.map(({ id, name }) => ({ id, name })), tailnet, readAt } };
  }

  function current(fresh = false): Promise<Look> {
    if (fresh || !kept || now() - kept.at >= ttl) {
      const value = look();
      kept = { at: now(), value };
      value.catch(() => { if (kept?.value === value) kept = null; });
    }
    return kept.value;
  }

  async function serverById(id: string): Promise<DevServer> {
    const server = (await current(true)).report.servers.find((entry) => entry.id === id);
    if (!server) throw new DevServerError(404, 'not_found', 'no such dev server');
    return server;
  }

  return {
    /** The report; with `sessionId`, only the servers that session started (and no others). */
    async report(sessionId?: string): Promise<DevServersReport> {
      const { report } = await current();
      if (!sessionId) return report;
      return { ...report, servers: report.servers.filter((server) => server.source?.sessionId === sessionId), others: [] };
    },
    /** Takes one of the others in (tier 3). */
    async adopt(input: AdoptDevServer): Promise<DevServer> {
      const look = await current();
      const entry = look.others.get(input.key);
      if (!entry) throw new DevServerError(404, 'not_found', 'no such listener among the others');
      const sessions = input.sourceSessionId ? await deps.sessions() : [];
      const sourceSession = input.sourceSessionId ? sessions.find((session) => session.id === input.sourceSessionId) : undefined;
      if (input.sourceSessionId && !sourceSession) throw new DevServerError(404, 'not_found', 'no such session');
      const id = await serial(async () => {
        const file = await deps.store.load();
        const record = newRecord('adopted', liveOf(entry.listener, entry.details), {
          name: input.name, projectId: input.projectId,
          source: sourceSession ? { sessionId: sourceSession.id, title: sourceSession.title, projectId: sourceSession.projectId, agent: null } : null,
        }, new Date(now()).toISOString());
        file.records.push(record);
        await deps.store.save(file);
        return record.id;
      });
      return serverById(id);
    },
    /**
     * A folder moved or renamed (ADR 0102, through ModuleHost.paths.onRelocate):
     * the records' folders in it put where `map` says, in the records'
     * turn; how many change (`write` false only counts). The command line
     * is left as it was seen: it is what ran.
     */
    async relocate(map: (p: string) => string | null, write: boolean): Promise<number> {
      return serial(async () => {
        const file = await deps.store.load();
        const moved = file.records.flatMap((record) => {
          const cwd = record.cwd ? map(record.cwd) : null;
          return cwd === null ? [] : [{ record, cwd }];
        });
        if (write && moved.length > 0) {
          for (const { record, cwd } of moved) record.cwd = cwd;
          await deps.store.save(file);
          kept = null;
        }
        return moved.length;
      });
    },
    /** Renames it (null: the made-up name again) or moves it to another project. */
    async update(id: string, patch: UpdateDevServer): Promise<DevServer> {
      await serial(async () => {
        const file = await deps.store.load();
        const record = file.records.find((entry) => entry.id === id);
        if (!record) throw new DevServerError(404, 'not_found', 'no such dev server');
        if (patch.name !== undefined) record.name = patch.name;
        if (patch.projectId !== undefined) record.projectId = patch.projectId;
        await deps.store.save(file);
      });
      return serverById(id);
    },
    /** Forgets the record, stopping its share first. */
    async forget(id: string): Promise<void> {
      await serial(async () => {
        const file = await deps.store.load();
        const record = file.records.find((entry) => entry.id === id);
        if (!record) throw new DevServerError(404, 'not_found', 'no such dev server');
        await shares.remove(record);
        file.records = file.records.filter((entry) => entry !== record);
        await deps.store.save(file);
      });
      kept = null;
    },
    /**
     * 分享到 tailnet (§6.1): the host's Tailscale serves the running server
     * at an HTTPS tailnet address. `created` is false when it already was.
     */
    async share(id: string): Promise<{ server: DevServer; created: boolean }> {
      const look = await current(true);
      const server = look.report.servers.find((entry) => entry.id === id);
      if (!server) throw new DevServerError(404, 'not_found', 'no such dev server');
      if (server.share) return { server, created: false };
      const make = await shares.prepare(server, look.report);
      await serial(async () => {
        const file = await deps.store.load();
        const record = file.records.find((entry) => entry.id === id);
        if (!record) throw new DevServerError(404, 'not_found', 'no such dev server');
        if (record.share) return;
        await make(record);
        try {
          await deps.store.save(file);
        } catch (error) {
          // Not kept: the address would stay up with nothing here to stop it.
          await shares.remove(record).catch(() => {});
          throw error;
        }
      });
      return { server: await serverById(id), created: true };
    },
    /** 停止分享: removes the share's own serve mapping (nothing else of the host's serve) and forgets it. */
    async unshare(id: string): Promise<DevServer> {
      await serial(async () => {
        const file = await deps.store.load();
        const record = file.records.find((entry) => entry.id === id);
        if (!record?.share) throw new DevServerError(404, 'not_found', 'no such share');
        await shares.remove(record);
        await deps.store.save(file);
      });
      return serverById(id);
    },
  };
}

export type DevServers = ReturnType<typeof createDevServers>;
