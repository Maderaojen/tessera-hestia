import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOST_MAINTENANCE_CHECK_MS, type HostSoftwareCheck } from '../../../src/contract/hostMaintenance.js';
import type { TailscaleInstall } from '../../../src/host-platform/index.js';
import { createHostMaintenance, type HostMaintenanceDeps } from '../../../src/extensions/host-maintenance/service.js';
import { hostMaintenanceStore } from '../../../src/extensions/host-maintenance/store.js';
import {
  TAILSCALE_BULLETINS_URL, TAILSCALE_RELEASES_URL, parseBulletins, tailscaleCheck, tailscaleUpdate,
} from '../../../src/extensions/host-maintenance/tailscale.js';
import { compareVersions } from '../../../src/extensions/host-maintenance/versions.js';
import { findInstallScript } from '../../../src/extensions/host-maintenance/paths.js';

// The feed as Tailscale served it on 2026-10-28, cut to a few items:
// TS-2026-014–017 (fixed in 1.104.4), 013 (1.104.2), 012 (libtailscale
// 0.2.0), 011 (1.102.3) and 003 (a control-plane fix, no version).
const FEED = readFileSync(path.join(import.meta.dirname, '../../fixtures/host-maintenance/tailscale-security-bulletins.xml'), 'utf8');
const RELEASES = JSON.stringify({ Tarballs: { amd64: 'tailscale_1.104.4_amd64.tgz' }, Version: '1.104.4' });

describe('versions', () => {
  it('compares by number, not as text', () => {
    expect(compareVersions('1.98.9', '1.104.4')).toBeLessThan(0);
    expect(compareVersions('1.104.4', '1.104.4')).toBe(0);
    expect(compareVersions('1.104.10', '1.104.4')).toBeGreaterThan(0);
  });
});

describe('Tailscale’s security bulletins', () => {
  it('keeps the ones naming the client version that fixes them', () => {
    const bulletins = parseBulletins(FEED);
    expect(bulletins.map((bulletin) => [bulletin.id, bulletin.fixedIn])).toEqual(expect.arrayContaining([
      ['TS-2026-017', '1.104.4'], ['TS-2026-014', '1.104.4'], ['TS-2026-013', '1.104.2'], ['TS-2026-011', '1.102.3'],
    ]));
    // libtailscale's 0.2.0 and a fix with nothing to update here are left out.
    expect(bulletins.map((bulletin) => bulletin.id)).not.toContain('TS-2026-012');
    expect(bulletins.map((bulletin) => bulletin.id)).not.toContain('TS-2026-003');
    expect(bulletins.find((bulletin) => bulletin.id === 'TS-2026-017')).toMatchObject({
      url: 'https://tailscale.com/security-bulletins/#ts-2026-017', publishedAt: '2026-10-26T00:00:00.000Z',
    });
  });

  it('passes on only https links: the app opens them as they come', () => {
    const item = (link: string) => `<item><title>TS-X</title><link>${link}</link><description>Fixed in Tailscale v1.104.4 or newer.</description></item>`;
    const feed = ['javascript:alert(1)', 'http://tailscale.com/x', 'file:///etc/passwd', 'hestia://open', 'https://tailscale.com/security-bulletins/#ts-x', 'https://']
      .map(item).join('');
    expect(parseBulletins(feed).map((bulletin) => bulletin.url)).toEqual(['https://tailscale.com/security-bulletins/#ts-x']);
  });

  it('says security when this version lacks a fix, update when only a newer release is out', () => {
    const published = { latest: '1.104.4', bulletins: parseBulletins(FEED) };
    const pulsar = tailscaleCheck('1.102.4', published, null);
    expect(pulsar.level).toBe('security');
    expect(pulsar.bulletins.map((bulletin) => bulletin.id)).toEqual(['TS-2026-017', 'TS-2026-016', 'TS-2026-015', 'TS-2026-014', 'TS-2026-013']);
    expect(tailscaleCheck('1.104.4', published, null).level).toBe('current');
    expect(tailscaleCheck('1.104.4', { latest: '1.106.0', bulletins: published.bulletins }, null).level).toBe('update');
    expect(tailscaleCheck(null, published, null).level).toBe('unknown');
    expect(tailscaleCheck('1.102.4', null, null)).toMatchObject({ level: 'unknown', bulletins: [] });
  });

  it('names who updates it, and how', () => {
    const install = (source: TailscaleInstall['source']): TailscaleInstall => ({ cli: ['tailscale'], source });
    expect(tailscaleUpdate(install('hestia'), '/opt/hestia/api/scripts/install.sh')).toEqual({ by: 'hestia', command: '/opt/hestia/api/scripts/install.sh --update-tailscale' });
    expect(tailscaleUpdate(install('package'), 'x')).toEqual({ by: 'command', command: 'sudo tailscale update', root: true });
    expect(tailscaleUpdate(install('homebrew'), 'x')).toEqual({ by: 'command', command: 'brew upgrade tailscale', root: false });
    expect(tailscaleUpdate(install('app'), 'x')).toEqual({ by: 'app' });
  });

  it('finds this installation’s install.sh', () => {
    expect(findInstallScript()).toBe(path.resolve(import.meta.dirname, '../../../scripts/install.sh'));
  });
});

describe('the checks', () => {
  let dir: string;
  let now: number;
  let version: string;
  let fetches: string[];
  let pushed: HostSoftwareCheck[];
  let fail: boolean;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-host-maintenance-'));
    now = Date.parse('2026-10-28T00:00:00Z');
    version = '1.102.4';
    fetches = [];
    pushed = [];
    fail = false;
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function make(overrides: Partial<HostMaintenanceDeps> = {}) {
    return createHostMaintenance({
      now: () => now,
      fetchText: async (url) => {
        fetches.push(url);
        if (fail) throw new Error('offline');
        return url === TAILSCALE_RELEASES_URL ? RELEASES : FEED;
      },
      software: {
        tailscale: async () => ({ cli: ['/home/me/.local/bin/tailscale', '--socket=/run/user/1/tailscale/tailscaled.sock'], source: 'hestia' }),
        tailscaleStatus: async () => ({ backendState: 'Running', version, dnsName: null, ipv4: [], ipv6: [], certDomains: [] }),
        tailscaleServe: async () => [],
      },
      store: hostMaintenanceStore(path.join(dir, 'host-maintenance.json')),
      installScript: '/opt/hestia/api/scripts/install.sh',
      notify: async (check) => { pushed.push(check); },
      ...overrides,
    });
  }

  it('knows nothing published before the first check, then asks both files once a day', async () => {
    const service = make();
    expect((await service.report()).checks[0]).toMatchObject({ installed: '1.102.4', latest: null, level: 'unknown' });
    const first = await service.check();
    expect(fetches.sort()).toEqual([TAILSCALE_BULLETINS_URL, TAILSCALE_RELEASES_URL].sort());
    expect(first.checks[0]).toMatchObject({ installed: '1.102.4', latest: '1.104.4', level: 'security', update: { by: 'hestia', command: '/opt/hestia/api/scripts/install.sh --update-tailscale' } });
    expect(first.checkedAt).toBe('2026-10-28T00:00:00.000Z');
    now += HOST_MAINTENANCE_CHECK_MS - 1;
    await service.check();
    expect(fetches).toHaveLength(2);
    now += 1;
    await service.check();
    expect(fetches).toHaveLength(4);
  });

  it('remembers what was published across a restart', async () => {
    await make().check();
    const restarted = make();
    await restarted.check();
    expect(fetches).toHaveLength(2);
    expect((await restarted.report()).checks[0].level).toBe('security');
  });

  it('pushes a security update once, and again only for a newer fix', async () => {
    const service = make();
    await service.check();
    expect(pushed.map((check) => check.installed)).toEqual(['1.102.4']);
    now += HOST_MAINTENANCE_CHECK_MS;
    await service.check();
    expect(pushed).toHaveLength(1);
    // Updated, then a later fix comes out that this version lacks.
    version = '1.104.4';
    now += HOST_MAINTENANCE_CHECK_MS;
    const later = FEED.replace('<title>TS-2026-017</title>', '<title>TS-2026-018</title>').replaceAll('1.104.4 or newer', '1.104.6 or newer');
    const service2 = make({ fetchText: async (url) => (url === TAILSCALE_RELEASES_URL ? JSON.stringify({ Version: '1.104.6' }) : later) });
    await service2.check();
    expect(pushed.map((check) => check.installed)).toEqual(['1.102.4', '1.104.4']);
  });

  it('sees an update done on the host within a minute, without asking the publishers', async () => {
    const service = make();
    await service.check();
    version = '1.104.4';
    expect((await service.report()).checks[0].level).toBe('security');
    now += 60_000;
    expect((await service.report()).checks[0].level).toBe('current');
    expect(fetches).toHaveLength(2);
  });

  it('a failure keeps what was known, says so, and is retried an hour later, not at once', async () => {
    const service = make();
    await service.check();
    now += HOST_MAINTENANCE_CHECK_MS;
    fail = true;
    const failed = await service.check();
    expect(failed).toMatchObject({ checkFailed: true, checkedAt: '2026-10-28T00:00:00.000Z' });
    expect(failed.checks[0].latest).toBe('1.104.4');
    await service.check();
    expect(fetches).toHaveLength(4);
    now += 60 * 60 * 1000;
    fail = false;
    expect(await service.check()).toMatchObject({ checkFailed: false });
    expect(fetches).toHaveLength(6);
  });

  it('a check asked for by hand asks again, at most once a minute', async () => {
    const service = make();
    await service.check({ manual: true });
    await service.check({ manual: true });
    expect(fetches).toHaveLength(2);
    now += 60_000;
    await service.check({ manual: true });
    expect(fetches).toHaveLength(4);
  });

  it('says unknown, with no way to update, where there is no Tailscale', async () => {
    const service = make({ software: { tailscale: async () => null, tailscaleStatus: async () => null, tailscaleServe: async () => null } });
    await service.check();
    expect((await service.report()).checks[0]).toMatchObject({ installed: null, level: 'unknown', update: null });
    expect(pushed).toEqual([]);
  });
});
