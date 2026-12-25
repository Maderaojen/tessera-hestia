import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { HostSampler, HostSnapshot } from '@maderaojen/host-metrics';
import { HOST_STATUS_ALERT_CHECK_MS, HOST_STATUS_ALERT_REPEAT_MS, HOST_STATUS_ALERT_SUSTAIN_MS, HOST_STATUS_ALERTS_CAPABILITY } from '../../../src/contract/hostStatus.js';
import { alertText } from '../../../src/extensions/host-status/alertPush.js';
import { alertReadings, createHostStatusAlerts, type AlertMessage } from '../../../src/extensions/host-status/alerts.js';
import { createHostStatusModule } from '../../../src/extensions/host-status/index.js';
import { inLocale } from '../../../src/i18n/index.js';
import { stubModuleHost } from '../../support/module-host.js';

const GB = 1024 ** 3;
const snapshot = (memoryShare: number, over: Partial<HostSnapshot> = {}): HostSnapshot => ({
  at: 0, platform: 'linux', cpu: { total: 0.2, cores: [0.2] }, cores: 1,
  memory: { totalBytes: 10 * GB, usedBytes: memoryShare * 10 * GB, availableBytes: (1 - memoryShare) * 10 * GB, cachedBytes: null },
  swap: { totalBytes: 0, usedBytes: 0 }, memoryPressure: null, disks: [{ paths: ['/'], totalBytes: 100, usedBytes: 10, availableBytes: 90 }], load: [0, 0, 0], uptimeSeconds: 1,
  thermal: { kind: 'unavailable' }, processes: null, network: null, diskIo: null, ...over,
});

// Alerts with a hand-turned clock: each `minute()` is one check a minute later.
function setUp(readings: () => HostSnapshot, enabled = false) {
  let clock = 0;
  let stored = { enabled };
  const sent: AlertMessage[] = [];
  const sample = vi.fn(async () => readings());
  const sampler: HostSampler = { sample, reset: vi.fn() };
  let timer: (() => void) | null = null;
  const alerts = createHostStatusAlerts({
    sampler, load: async () => stored, save: async (settings) => { stored = settings; }, send: async (message) => { sent.push(message); },
    checkMs: HOST_STATUS_ALERT_CHECK_MS, sustainMs: HOST_STATUS_ALERT_SUSTAIN_MS, repeatMs: HOST_STATUS_ALERT_REPEAT_MS,
    now: () => clock, every: (pass) => { timer = () => { void pass.run(); }; return { stop: () => { timer = null; } }; },
  });
  const minute = async (count = 1) => {
    for (let index = 0; index < count; index += 1) {
      clock += HOST_STATUS_ALERT_CHECK_MS;
      await alerts.check();
    }
  };
  return { alerts, sent, sample, minute, ticking: () => timer !== null, stored: () => stored };
}

describe('host status alerts', () => {
  it('runs nothing while off, the default', async () => {
    const { alerts, sample, ticking } = setUp(() => snapshot(0.99));
    await alerts.start();
    expect(ticking()).toBe(false);
    expect(sample).not.toHaveBeenCalled();
  });

  it('tells once a reading has stayed too high for five minutes, not again soon, and once when it is back', async () => {
    let share = 0.95;
    const { alerts, sent, minute, ticking } = setUp(() => snapshot(share), true);
    await alerts.start();
    expect(ticking()).toBe(true);
    await minute(4);
    expect(sent).toEqual([]);
    await minute(1);
    expect(sent).toEqual([{ measure: 'memory', kind: 'high', value: { percent: 95 }, minutes: 5 }]);
    await minute(30);
    expect(sent).toHaveLength(1);
    share = 0.85; // high, but no longer too high
    await minute(1);
    expect(sent.at(-1)).toMatchObject({ measure: 'memory', kind: 'normal' });
    // Too high again within the repeat window: not told again.
    share = 0.95;
    await minute(10);
    expect(sent).toHaveLength(2);
  });

  it('forgets a short spike', async () => {
    let share = 0.95;
    const { alerts, sent, minute } = setUp(() => snapshot(share), true);
    await alerts.start();
    await minute(3);
    share = 0.5;
    await minute(1);
    share = 0.95;
    await minute(4);
    expect(sent).toEqual([]);
  });

  it('stops checking when switched off, and starts when switched on', async () => {
    const { alerts, ticking, stored } = setUp(() => snapshot(0.5));
    await alerts.setEnabled(true);
    expect(ticking()).toBe(true);
    expect(stored()).toEqual({ enabled: true });
    await alerts.setEnabled(false);
    expect(ticking()).toBe(false);
  });

  it('judges each measure by the same thresholds as the page', () => {
    const levels = alertReadings(snapshot(0.93, {
      cpu: { total: 0.91, cores: [0.91] }, swap: { totalBytes: 100, usedBytes: 10 }, disks: [{ paths: ['/'], totalBytes: 100, usedBytes: 96, availableBytes: 4 }],
      thermal: { kind: 'sensors', sensors: [{ chip: 'k10temp', label: 'Tctl', celsius: 91.4, highCelsius: null, criticalCelsius: null, cpu: true }] },
    })).map((reading) => [reading.measure, reading.level, reading.value]);
    expect(levels).toEqual([
      ['cpu', 'danger', { percent: 91 }], ['memory', 'danger', { percent: 93 }], ['swap', 'normal', { percent: 10 }], ['disk', 'danger', { percent: 96 }], ['thermal', 'danger', { celsius: 91 }],
    ]);
    expect(alertReadings(snapshot(0.1, { cpu: null, thermal: { kind: 'pressure', level: 'serious' } })).find((reading) => reading.measure === 'thermal')?.level).toBe('danger');
  });

  it('words its pushes in the host language', () => {
    expect(inLocale('zh-TW', () => alertText({ measure: 'memory', kind: 'high', value: { percent: 95 }, minutes: 5 }))).toEqual({ title: '主機狀態', body: '記憶體用量過高（95%），已持續 5 分鐘。' });
    expect(inLocale('en-US', () => alertText({ measure: 'thermal', kind: 'high', value: {}, minutes: 6 }).body)).toBe('The host has been overheating for 6 minutes.');
    expect(inLocale('zh-TW', () => alertText({ measure: 'disk', kind: 'normal', value: {}, minutes: 0 }).body)).toBe('磁碟空間已恢復正常。');
  });

  it('is switched by GET and PUT /api/host-status/alerts', async () => {
    let stored = { enabled: false };
    const module = createHostStatusModule(stubModuleHost(), {
      metrics: { platform: 'linux', cpuTimes: () => [], memory: async () => { throw new Error('x'); }, swap: async () => null, disks: async () => [], loadAverage: () => [0, 0, 0], uptimeSeconds: () => 1, thermal: async () => ({ kind: 'unavailable' }), processes: async () => [] },
      alerts: { load: async () => stored, save: async (settings) => { stored = settings; }, every: () => ({ stop() {} }) },
      paneSessions: { read: async () => new Map(), forget: () => {} },
    });
    expect(module.capabilities).toContain(HOST_STATUS_ALERTS_CAPABILITY);
    const app = express();
    app.use(express.json());
    for (const route of module.routes) app.use(`/api${route.path}`, route.router);
    expect((await request(app).get('/api/host-status/alerts')).body).toEqual({ enabled: false });
    expect((await request(app).put('/api/host-status/alerts').send({ enabled: true })).body).toEqual({ enabled: true });
    expect(stored).toEqual({ enabled: true });
    expect((await request(app).put('/api/host-status/alerts').send({ enabled: 'yes' })).status).toBe(400);
  });
});
