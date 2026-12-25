import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('launch-profiles.json', () => {
  let root: string;

  beforeEach(async () => {
    vi.resetModules();
    root = await mkdtemp(path.join(os.tmpdir(), 'launch-profiles-test-'));
    process.env.HESTIA_STATE_DIR = root;
  });

  afterEach(async () => {
    delete process.env.HESTIA_STATE_DIR;
    await rm(root, { recursive: true, force: true });
  });

  it('still reads a file written before account sources, with its janus section', async () => {
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, 'launch-profiles.json'), JSON.stringify({
      version: 1,
      native: { claude: { executable: '/opt/claude', args: ['--verbose'] }, codex: { executable: 'codex', args: [] }, gemini: { executable: 'gemini', args: [] } },
      janus: { lastDiscoveredAt: '2026-10-01T00:00:00.000Z', profiles: [{ source: 'janus', provider: 'claude', name: 'old', state: 'ready', home: '/x', conversation_root: '/x/projects', janusExecutable: '/old/janus' }] },
    }));
    const { getLaunchProfileCatalog } = await import('../src/launch-profiles/index.js');
    const catalog = await getLaunchProfileCatalog(true);
    expect(catalog.profiles.find((profile) => profile.id === 'native:claude')).toMatchObject({ executable: '/opt/claude', args: ['--verbose'] });
    // Never read back as launch options.
    expect(catalog.profiles.every((profile) => profile.source === 'native')).toBe(true);
    expect(catalog).toMatchObject({ problems: [], extraSourcesAvailable: false });
  });

  it('reads a file without a janus section the same way', async () => {
    await writeFile(path.join(root, 'launch-profiles.json'), JSON.stringify({
      version: 1, native: { claude: { executable: '/opt/claude', args: [] }, codex: { executable: 'codex', args: [] }, gemini: { executable: 'gemini', args: [] } },
    }));
    const { getLaunchProfileCatalog } = await import('../src/launch-profiles/index.js');
    expect((await getLaunchProfileCatalog(true)).profiles.find((profile) => profile.id === 'native:claude')).toMatchObject({ executable: '/opt/claude' });
  });
});
