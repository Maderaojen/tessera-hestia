import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProtectedFolders, PermissionPending } from '../src/host-platform/protected-folders.js';

// A read the system holds until someone answers it.
function heldRead<T>(): { read: () => Promise<T>; answer: (value: T) => void } {
  let answer!: (value: T) => void;
  const pending = new Promise<T>((resolve) => { answer = resolve; });
  return { read: () => pending, answer };
}

describe('protected folders', () => {
  const folders = ['/Users/me/Documents', '/Volumes'];

  it('knows the guarded folder a path is in, ignoring case, and nothing outside', () => {
    const guard = createProtectedFolders(folders);
    expect(guard.folderOf('/Users/me/Documents')).toBe('/Users/me/Documents');
    expect(guard.folderOf('/Users/me/documents/project')).toBe('/Users/me/Documents');
    expect(guard.folderOf('/Users/me/DocumentsOld')).toBeNull();
    expect(guard.folderOf('/Users/me/work')).toBeNull();
  });

  it('reads outside guarded folders without any limit', async () => {
    const guard = createProtectedFolders(folders, { timeoutMs: 10 });
    const held = heldRead<string>();
    void guard.read('/Users/me/Documents/a', held.read).catch(() => undefined);
    await expect(guard.read('/Users/me/work', async () => 'listed')).resolves.toBe('listed');
  });

  it('stops waiting on an unanswered read, and refuses a second one at once while the first still holds', async () => {
    const guard = createProtectedFolders(folders, { timeoutMs: 20 });
    const held = heldRead<string>();
    await expect(guard.read('/Users/me/Documents', held.read)).rejects.toBeInstanceOf(PermissionPending);
    let started = false;
    const second = guard.read('/Volumes/usb', async () => { started = true; return 'x'; });
    await expect(second).rejects.toMatchObject({ folder: '/Users/me/Documents' });
    expect(started).toBe(false);
  });

  it('reads a folder freely once the system has answered for it', async () => {
    const guard = createProtectedFolders(folders, { timeoutMs: 20 });
    const held = heldRead<string>();
    const first = guard.read('/Users/me/Documents', held.read);
    held.answer('allowed');
    await expect(first).resolves.toBe('allowed');
    const reads = await Promise.all([1, 2, 3].map((n) => guard.read(`/Users/me/Documents/${n}`, async () => n)));
    expect(reads).toEqual([1, 2, 3]);
  });

  it('frees the slot when a held read finally ends after the caller gave up', async () => {
    const guard = createProtectedFolders(folders, { timeoutMs: 10 });
    const held = heldRead<string>();
    await expect(guard.read('/Users/me/Documents', held.read)).rejects.toBeInstanceOf(PermissionPending);
    held.answer('late');
    await new Promise((resolve) => setImmediate(resolve));
    await expect(guard.read('/Volumes/usb', async () => 'mounted')).resolves.toBe('mounted');
  });

  it('ensure: lists the guarded folder once (what the system asks about), then lets everything in it through', async () => {
    const guarded = mkdtempSync(path.join(os.tmpdir(), 'hestia-guarded-'));
    const guard = createProtectedFolders([guarded], { timeoutMs: 1000 });
    await expect(guard.ensure(path.join(guarded, 'project'))).resolves.toBeUndefined();
    const reads = await Promise.all([1, 2].map((n) => guard.read(path.join(guarded, String(n)), async () => n)));
    expect(reads).toEqual([1, 2]);
    await expect(guard.ensure('/Users/me/work')).resolves.toBeUndefined();
  });

  it('ensure: while another guarded read still waits, says so at once', async () => {
    const guard = createProtectedFolders(folders, { timeoutMs: 20 });
    const held = heldRead<string>();
    void guard.read('/Users/me/Documents', held.read).catch(() => undefined);
    await expect(guard.ensure('/Volumes/usb/project')).rejects.toBeInstanceOf(PermissionPending);
  });
});
