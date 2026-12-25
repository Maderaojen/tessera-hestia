import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { janusManage } from '../../../src/extensions/janus/manage.js';
import { parseJanusProfiles } from '../../../src/extensions/janus/legacy.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
const exec = promisify(execFile);
let temp: string | undefined;
afterEach(async () => { vi.unstubAllEnvs(); if (temp) await rm(temp, { recursive: true, force: true }); });
it('installs the shipped artifact, creates an isolated profile, and exposes it to Hestia before any conversation', async () => {
  temp = await mkdtemp(path.join(os.tmpdir(), 'hestia-janus-bundle-'));
  const fake = path.join(temp, 'fake-cli');
  await writeFile(fake, '#!/bin/sh\nprintf "%s\\n" "$CLAUDE_CONFIG_DIR"\n', { mode: 0o755 });
  for (const [key, value] of Object.entries({ HOME: temp, JANUS_CONFIG_DIR: path.join(temp, 'config'), JANUS_DATA_DIR: path.join(temp, 'program'), JANUS_BIN_DIR: path.join(temp, 'bin'), JANUS_CLAUDE_BIN: fake, JANUS_CODEX_BIN: fake, JANUS_SKIP_SETUP: '1' })) vi.stubEnv(key, value);
  const installer = path.resolve(import.meta.dirname, '../../../scripts/install/janus.sh');
  await exec('bash', [installer]);
  const executable = path.join(temp, 'bin/janus');
  vi.stubEnv('HESTIA_JANUS_BIN', executable);
  const janus = janusManage(createModuleHost());
  expect(await janus.status()).toMatchObject({ state: 'ready', version: '0.2.0', canEnable: false });
  const created = await janus.create({ provider: 'claude', name: 'claude-work', label: '工作', command: 'claude-work' });
  expect(created).toMatchObject({ id: 'janus:claude:claude-work', label: '工作', ready: true, source: 'janus', launchable: true, command: 'claude-work' });
  await expect(janus.create({ provider: 'claude', name: 'claude-work', label: '工作', command: 'claude-work' })).rejects.toMatchObject({ code: 'profile_exists', kind: 'conflict' });
  const { stdout } = await exec(executable, ['paths', '--json']);
  const parsed = await parseJanusProfiles(JSON.parse(stdout), executable, { canonicalize: realpath, isReadableDirectory: async (p) => (await stat(p)).isDirectory() }, createModuleHost());
  expect(parsed.accounts.filter((account) => account.launchable)).toHaveLength(1);
  expect(parsed.accounts[0]!.label).toBe('工作');
  expect(parsed.rejected).toBe(0);
  expect((await exec(path.join(temp, 'bin/claude-work'))).stdout.trim()).toBe(path.join(temp, 'config/profiles/claude-work'));
  expect(await readFile(path.join(temp, 'config/profiles.tsv'), 'utf8')).toContain('claude-work');
  // Updating the standalone program does not change account registration.
  const before = await readFile(path.join(temp, 'config/profiles.tsv'));
  await exec('bash', [installer]);
  expect(await readFile(path.join(temp, 'config/profiles.tsv'))).toEqual(before);
}, 30_000); // slow: runs the real janus installer
