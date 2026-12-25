import { afterEach, beforeEach } from 'vitest';
import { __resetAccountSourcesForTests, registerAccountSource } from '../../src/accounts/registry.js';
import type { AccountSource } from '../../src/accounts/types.js';

/**
 * A source with the given id that runs an account the way Janus's does
 * (`<program> run <name>`), with the program its snapshot recorded. For a
 * core test whose recorded launches name such a source; Janus's own source
 * is tested in test/extensions/janus/.
 */
export function runAsSource(id: string): AccountSource {
  return {
    id,
    list: async () => ({ accounts: [], available: true, problem: null }),
    command: async ({ name, snapshot }) => (/^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(name) && snapshot?.executable
      ? { argv: [snapshot.executable, 'run', name], env: {}, unsetEnv: [] } : null),
  };
}

/** Registers runAsSource(id) around every test of the file. */
export function useRunAsSource(id: string): void {
  beforeEach(() => { registerAccountSource(runAsSource(id)); });
  afterEach(() => { __resetAccountSourcesForTests(); });
}
