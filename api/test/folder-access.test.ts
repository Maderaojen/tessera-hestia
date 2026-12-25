import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { darwinPrivacy, FULL_DISK_ACCESS_SETTING } from '../src/host-platform/darwin.js';
import { createHostPlatform, useHostPlatform } from '../src/host-platform/index.js';
import { adoptHostApp } from '../src/host-platform/host-app.js';
import { folderAccessRouter } from '../src/routes/folderAccess.js';

const failing = (code: string) => async () => { throw Object.assign(new Error(code), { code }); };

describe('macOS Full Disk Access (host-platform darwin.ts)', () => {
  it('reads it from whether the privacy database opens, never asking', async () => {
    const opened: string[] = [];
    const granted = darwinPrivacy({ run: vi.fn(), openForRead: async (file) => { opened.push(file); } });
    expect(await granted.fullAccess('/Users/u')).toBe('granted');
    expect(opened).toEqual(['/Users/u/Library/Application Support/com.apple.TCC/TCC.db']);
    expect(await darwinPrivacy({ run: vi.fn(), openForRead: failing('EPERM') }).fullAccess('/Users/u')).toBe('not_granted');
    expect(await darwinPrivacy({ run: vi.fn(), openForRead: failing('EACCES') }).fullAccess('/Users/u')).toBe('not_granted');
    expect(await darwinPrivacy({ run: vi.fn(), openForRead: failing('ENOENT') }).fullAccess('/Users/u')).toBe('unknown');
  });

  it('says unknown when the read never comes back (the system holding it)', async () => {
    vi.useFakeTimers();
    try {
      const pending = darwinPrivacy({ run: vi.fn(), openForRead: () => new Promise(() => {}) }).fullAccess('/Users/u');
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await pending).toBe('unknown');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the setting, the program picked out in Finder and on the clipboard; says what it could not', async () => {
    const run = vi.fn(async () => '');
    const copy = vi.fn(async () => {});
    expect(await darwinPrivacy({ run, copy }).showAccessSetting('/opt/node/bin/node')).toEqual({ shown: true, copied: true });
    expect(run.mock.calls).toEqual([['open', [FULL_DISK_ACCESS_SETTING]], ['open', ['-R', '/opt/node/bin/node']]]);
    expect(copy).toHaveBeenCalledWith('/opt/node/bin/node');
    expect(await darwinPrivacy({ run: vi.fn(async () => { throw new Error('no GUI'); }), copy }).showAccessSetting('/x')).toEqual({ shown: false, copied: true });
    expect(await darwinPrivacy({ run, copy: async () => { throw new Error('no pbcopy'); } }).showAccessSetting('/x')).toEqual({ shown: true, copied: false });
  });
});

describe('GET /folder-access, POST /folder-access/show', () => {
  afterEach(() => useHostPlatform(null));
  const app = () => express().use('/folder-access', folderAccessRouter);

  it('answers the platform\'s status and the program to grant it to, and asks it to show the setting', async () => {
    const platform = createHostPlatform('darwin');
    const showAccessSetting = vi.fn(async () => ({ shown: true, copied: true }));
    useHostPlatform({ ...platform, privacy: { ...platform.privacy, fullAccess: async () => 'not_granted', showAccessSetting } });
    const status = await request(app()).get('/folder-access');
    expect(status.body).toEqual({ status: 'not_granted', executable: expect.stringMatching(/node/) });
    const shown = await request(app()).post('/folder-access/show');
    expect(shown.body).toEqual({ shown: true, copied: true });
    expect(showAccessSetting).toHaveBeenCalledWith(status.body.executable);
  });

  it('names the app the service runs node under, when there is one: the system holds the permission against it', async () => {
    const platform = createHostPlatform('darwin');
    const showAccessSetting = vi.fn(async () => ({ shown: true, copied: true }));
    useHostPlatform({ ...platform, privacy: { ...platform.privacy, fullAccess: async () => 'granted', showAccessSetting } });
    adoptHostApp({ HESTIA_HOST_APP: '/Users/u/Library/Application Support/Hestia/hestia-api/Hestia.app' });
    try {
      expect((await request(app()).get('/folder-access')).body).toEqual({ status: 'granted', executable: '/Users/u/Library/Application Support/Hestia/hestia-api/Hestia.app' });
      await request(app()).post('/folder-access/show');
      expect(showAccessSetting).toHaveBeenCalledWith('/Users/u/Library/Application Support/Hestia/hestia-api/Hestia.app');
    } finally {
      adoptHostApp({});
    }
  });

  it('is not applicable on Linux', async () => {
    useHostPlatform(createHostPlatform('linux'));
    expect((await request(app()).get('/folder-access')).body.status).toBe('not_applicable');
    expect((await request(app()).post('/folder-access/show')).body).toEqual({ shown: false, copied: false });
  });
});
