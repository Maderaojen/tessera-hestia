import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { findJanus } from '../../../src/extensions/janus/bin.js';
import { createModuleHost } from '../../../src/module-host/ports.js';

// Without its own fake, no test may reach this host's real janus
// (test/setup-state-dir.ts points HESTIA_JANUS_BIN at a path that never exists).
describe('janus isolation', () => {
  it('finds no janus unless a test points at its own', async () => {
    expect(process.env.HESTIA_JANUS_BIN?.startsWith(os.tmpdir())).toBe(true);
    const host = createModuleHost();
    expect(await findJanus(host.programs, host.paths.userBin)).toBeNull();
  });
});
