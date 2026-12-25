import type { ScheduleEvery } from './watch.js';
import { cpuTemperature, diskShare, hottestSensor, type HostSampler, type HostSnapshot } from '@maderaojen/host-metrics';
import {
  HOST_STATUS_ALERT_MEASURES, HOST_STATUS_THRESHOLDS, THERMAL_PRESSURE_LEVEL, shareLevel, temperatureLevel,
  type HostStatusAlertMeasure, type HostStatusAlertSettings, type HostStatusLevel,
} from '../../contract/hostStatus.js';

// Pushes when a reading stays too high. Off
// by default; while off nothing runs — no timer, no reading. While on, the
// host is read every `checkMs` (60 s) without processes, network or disk
// throughput — memory, swap, the disks' space, temperature, and CPU over
// the minute from two os.cpus() readings — and judged by the same
// thresholds as the page (contract HOST_STATUS_THRESHOLDS). A measure too
// high for `sustainMs` (5 min) is told once; told again only after
// `repeatMs` (3 h); and once it is back below too high, one push says so.

export type AlertReading = { measure: HostStatusAlertMeasure; level: HostStatusLevel; value: { percent?: number; celsius?: number } };

/** Each watched measure's level in a snapshot; a part not read is left out. */
export function alertReadings(snapshot: HostSnapshot): AlertReading[] {
  const readings: AlertReading[] = [];
  const share = (measure: HostStatusAlertMeasure, value: number, thresholds: { warning: number; danger: number }) => {
    readings.push({ measure, level: shareLevel(value, thresholds), value: { percent: Math.round(value * 100) } });
  };
  if (snapshot.cpu) share('cpu', snapshot.cpu.total, HOST_STATUS_THRESHOLDS.cpu);
  if (snapshot.memory && snapshot.memory.totalBytes > 0) share('memory', snapshot.memory.usedBytes / snapshot.memory.totalBytes, HOST_STATUS_THRESHOLDS.memory);
  if (snapshot.swap && snapshot.swap.totalBytes > 0) share('swap', snapshot.swap.usedBytes / snapshot.swap.totalBytes, HOST_STATUS_THRESHOLDS.swap);
  if (snapshot.disks?.length) share('disk', Math.max(...snapshot.disks.map(diskShare)), HOST_STATUS_THRESHOLDS.disk);
  const thermal = snapshot.thermal;
  if (thermal.kind === 'pressure') readings.push({ measure: 'thermal', level: THERMAL_PRESSURE_LEVEL[thermal.level], value: {} });
  else if (thermal.kind === 'sensors') {
    const sensor = cpuTemperature(thermal) ?? hottestSensor(thermal);
    if (sensor) readings.push({ measure: 'thermal', level: temperatureLevel(sensor), value: { celsius: Math.round(sensor.celsius) } });
  }
  return readings;
}

export type AlertMessage = { measure: HostStatusAlertMeasure; kind: 'high' | 'normal'; value: AlertReading['value']; minutes: number };

export type HostStatusAlertDeps = {
  /** A sampler reading no processes, network or disk throughput (index.ts makes it). */
  sampler: HostSampler;
  load(): Promise<HostStatusAlertSettings>;
  save(settings: HostStatusAlertSettings): Promise<void>;
  send(message: AlertMessage): Promise<void>;
  checkMs: number;
  sustainMs: number;
  repeatMs: number;
  now?: () => number;
  /** The host's schedule (ModuleHost.schedule's `every`): the check is a pass on it while switched on. */
  every: ScheduleEvery;
};

export type HostStatusAlerts = {
  /** Reads the setting and starts checking if it is on (the backend's start). */
  start(): Promise<void>;
  settings(): Promise<HostStatusAlertSettings>;
  setEnabled(enabled: boolean): Promise<HostStatusAlertSettings>;
  /** One check now (the timer's; tests). */
  check(): Promise<void>;
  running(): boolean;
  stop(): void;
};

export function createHostStatusAlerts(deps: HostStatusAlertDeps): HostStatusAlerts {
  const now = deps.now ?? Date.now;
  let timer: { stop(): void } | null = null;
  let checking: Promise<void> | null = null;
  // Per measure: since when it has been too high, whether that was told, when it was last told.
  const tooHighSince = new Map<HostStatusAlertMeasure, number>();
  const told = new Set<HostStatusAlertMeasure>();
  const lastTold = new Map<HostStatusAlertMeasure, number>();

  const check = (): Promise<void> => checking ??= (async () => {
    try {
      const snapshot = await deps.sampler.sample();
      const at = now();
      const readings = new Map(alertReadings(snapshot).map((reading) => [reading.measure, reading]));
      for (const measure of HOST_STATUS_ALERT_MEASURES) {
        const reading = readings.get(measure);
        if (!reading) continue; // not read this time (CPU on the first check): no change
        if (reading.level === 'danger') {
          const since = tooHighSince.get(measure) ?? at;
          tooHighSince.set(measure, since);
          const last = lastTold.get(measure);
          if (!told.has(measure) && at - since >= deps.sustainMs && (last === undefined || at - last >= deps.repeatMs)) {
            told.add(measure);
            lastTold.set(measure, at);
            await deps.send({ measure, kind: 'high', value: reading.value, minutes: Math.round((at - since) / 60_000) });
          }
        } else {
          tooHighSince.delete(measure);
          if (told.delete(measure)) await deps.send({ measure, kind: 'normal', value: reading.value, minutes: 0 });
        }
      }
    } catch (error) {
      console.error('[host-status] checking for alerts failed', error);
    } finally {
      checking = null;
    }
  })();

  const begin = () => {
    if (timer !== null) return;
    timer = deps.every({ id: 'host-status.alerts', everyMs: deps.checkMs, run: check });
    // The first reading only sets CPU's starting point.
    void check();
  };
  const stop = () => {
    timer?.stop();
    timer = null;
    tooHighSince.clear();
    told.clear();
    deps.sampler.reset();
  };

  return {
    async start() {
      if ((await deps.load()).enabled) begin();
    },
    settings: () => deps.load(),
    async setEnabled(enabled) {
      await deps.save({ enabled });
      if (enabled) begin();
      else stop();
      return { enabled };
    },
    check,
    running: () => timer !== null,
    stop,
  };
}
