import { cpuTemperature, diskShare, hottestSensor, rootsOf, topProcesses, type HostSnapshot, type ProcessUsage } from '@maderaojen/host-metrics';
import {
  HOST_STATUS_TOP, type HostDisk, type HostDiskIo, type HostDiskRole, type HostNetwork, type HostProcess, type HostProcessGroup, type HostProcessSession, type HostSessionUsage, type HostStatusPoint, type HostStatusSample,
} from '../../contract/hostStatus.js';

// From the package's snapshot to what the page shows (contract/hostStatus.ts):
// the processes grouped and cut to the top few, the disks named by what
// they hold for Hestia.

export type ProcessOwners = {
  /** The backend's own pid. */
  hestiaPid: number;
  /** The AI CLIs' program names (the runtimes' processIdentity.commands). */
  aiNames: ReadonlySet<string>;
  /** The user Hestia runs as; their other programs are `mine`. */
  uid: number | null;
};

export function processGroup(process: Pick<ProcessUsage, 'pid' | 'name' | 'uid'>, owners: ProcessOwners): HostProcessGroup {
  if (process.pid === owners.hestiaPid) return 'hestia';
  if (owners.aiNames.has(process.name)) return 'ai';
  return owners.uid !== null && process.uid === owners.uid ? 'mine' : 'system';
}

/** Each session's pane root pid, with the session it is (sessions.ts builds it from tmux and the registry). */
export type PaneSessions = ReadonlyMap<number, HostProcessSession>;

function toProcess(process: ProcessUsage, owners: ProcessOwners, sessionOf: (pid: number) => HostProcessSession | null): HostProcess {
  return { pid: process.pid, name: process.name, group: processGroup(process, owners), cpuPercent: process.cpuPercent, memoryBytes: process.rssBytes, session: sessionOf(process.pid) };
}

/** The roles of the paths asked about (DiskInfo.paths), in the same order as the paths were given. */
export type DiskPaths = readonly { path: string; role: HostDiskRole }[];

export function toSample(snapshot: HostSnapshot, owners: ProcessOwners, diskPaths: DiskPaths, panes: PaneSessions = new Map()): HostStatusSample {
  // Which pane each program runs under, by its parents, from the process list already read.
  const roots = snapshot.processes && panes.size ? rootsOf(snapshot.processes, new Set(panes.keys())) : new Map<number, number>();
  const sessionOf = (pid: number) => {
    const root = roots.get(pid);
    return root === undefined ? null : panes.get(root) ?? null;
  };
  const disks: HostDisk[] | null = snapshot.disks?.map((disk) => ({
    roles: [...new Set(diskPaths.filter((entry) => disk.paths.includes(entry.path)).map((entry) => entry.role))],
    totalBytes: disk.totalBytes,
    usedBytes: disk.usedBytes,
    availableBytes: disk.availableBytes,
  })) ?? null;
  return {
    at: new Date(snapshot.at).toISOString(),
    cpu: snapshot.cpu,
    cores: snapshot.cores,
    memory: snapshot.memory,
    swap: snapshot.swap,
    memoryPressure: snapshot.memoryPressure ?? null,
    disks,
    load: snapshot.load,
    uptimeSeconds: snapshot.uptimeSeconds,
    thermal: snapshot.thermal,
    topByCpu: snapshot.processes ? topProcesses(snapshot.processes, 'cpu', HOST_STATUS_TOP).map((process) => toProcess(process, owners, sessionOf)) : null,
    topByMemory: snapshot.processes ? topProcesses(snapshot.processes, 'memory', HOST_STATUS_TOP).map((process) => toProcess(process, owners, sessionOf)) : null,
    network: snapshot.network ? toNetwork(snapshot.network) : null,
    diskIo: snapshot.diskIo ? toDiskIo(snapshot.diskIo) : null,
    sessionUsage: snapshot.processes ? sessionUsage(snapshot.processes, sessionOf) : null,
  };
}

/** Each session's programs together (every one under its pane), from the process list already read. */
export function sessionUsage(processes: readonly ProcessUsage[], sessionOf: (pid: number) => HostProcessSession | null): HostSessionUsage[] {
  const bySession = new Map<string, HostSessionUsage>();
  for (const process of processes) {
    const session = sessionOf(process.pid);
    if (!session) continue;
    const usage = bySession.get(session.id) ?? { id: session.id, memoryBytes: 0, cpuPercent: null };
    usage.memoryBytes += process.rssBytes;
    if (process.cpuPercent !== null) usage.cpuPercent = Math.round(((usage.cpuPercent ?? 0) + process.cpuPercent) * 10) / 10;
    bySession.set(session.id, usage);
  }
  return [...bySession.values()];
}

const whole = (rate: number) => Math.round(rate);

function toNetwork(usage: NonNullable<HostSnapshot['network']>): HostNetwork {
  return {
    receivedBytesPerSecond: whole(usage.total.receivedBytesPerSecond),
    sentBytesPerSecond: whole(usage.total.sentBytesPerSecond),
    interfaces: usage.interfaces.map((entry) => ({ name: entry.name, receivedBytesPerSecond: whole(entry.receivedBytesPerSecond), sentBytesPerSecond: whole(entry.sentBytesPerSecond) })),
  };
}

function toDiskIo(usage: NonNullable<HostSnapshot['diskIo']>): HostDiskIo {
  return {
    readBytesPerSecond: whole(usage.total.readBytesPerSecond),
    writtenBytesPerSecond: whole(usage.total.writtenBytesPerSecond),
    disks: usage.disks.map((entry) => ({ name: entry.name, readBytesPerSecond: whole(entry.readBytesPerSecond), writtenBytesPerSecond: whole(entry.writtenBytesPerSecond) })),
  };
}

/** The history's point for a sample: CPU and memory as shares, the headline temperature, the network's and disks' totals. */
export function historyPoint(sample: HostStatusSample): HostStatusPoint {
  const sensor = sample.thermal.kind === 'sensors' ? cpuTemperature(sample.thermal) ?? hottestSensor(sample.thermal) : null;
  return {
    at: sample.at,
    cpu: sample.cpu ? round(sample.cpu.total) : null,
    memory: sample.memory && sample.memory.totalBytes > 0 ? round(sample.memory.usedBytes / sample.memory.totalBytes) : null,
    temperature: sensor ? sensor.celsius : null,
    network: sample.network ? sample.network.receivedBytesPerSecond + sample.network.sentBytesPerSecond : null,
    diskIo: sample.diskIo ? sample.diskIo.readBytesPerSecond + sample.diskIo.writtenBytesPerSecond : null,
  };
}

export { diskShare };

function round(share: number): number {
  return Math.round(share * 1000) / 1000;
}
