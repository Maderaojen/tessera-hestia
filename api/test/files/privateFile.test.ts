import { mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirPrivate, writePrivateFile } from '../../src/files/privateFile.js';

// Briefs and reports in a project's .hestia/: this user's only, whatever the umask.
describe('private files in .hestia/', () => {
  const umask = process.umask();
  afterEach(() => { process.umask(umask); });

  it('makes folders 0700 and files 0600 even under an open umask, and narrows a file made before', async () => {
    process.umask(0o000);
    const root = mkdtempSync(path.join(os.tmpdir(), 'hestia-private-'));
    const dir = path.join(root, '.hestia', 'delegations', 'd1');
    await mkdirPrivate(dir);
    expect(statSync(path.join(root, '.hestia')).mode & 0o777).toBe(0o700);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const brief = path.join(dir, 'brief.md');
    await writePrivateFile(brief, 'what the work is about');
    expect(statSync(brief).mode & 0o777).toBe(0o600);
    const old = path.join(dir, 'report.md');
    writeFileSync(old, 'old', { mode: 0o644 });
    await writePrivateFile(old, 'new');
    expect(statSync(old).mode & 0o777).toBe(0o600);
    expect(readFileSync(old, 'utf8')).toBe('new');
  });

  it('never writes through a link at the file’s name', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hestia-private-'));
    const elsewhere = path.join(root, 'elsewhere');
    writeFileSync(elsewhere, 'untouched');
    symlinkSync(elsewhere, path.join(root, 'brief.md'));
    await expect(writePrivateFile(path.join(root, 'brief.md'), 'brief')).rejects.toMatchObject({ code: expect.stringMatching(/ELOOP|EMLINK/) });
    expect(readFileSync(elsewhere, 'utf8')).toBe('untouched');
  });
});
