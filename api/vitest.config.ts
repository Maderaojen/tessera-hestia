import { defineConfig } from 'vitest/config';
import { TEST_HANG_LIMIT_MS, heavyJobCpus, vitestReporters, yieldToTheHost } from '../scripts/lib/heavy.mjs';
import { TEST_TIME_ZONE } from '../scripts/lib/test-env.mjs';

// Tests yield to the host's backend and SSH (scripts/lib/heavy.mjs).
yieldToTheHost();
// One time zone on every host and runner, from the start (scripts/lib/test-env.mjs;
// each file's setup also gives it a temp HOME and git settings of its own).
process.env.TZ = TEST_TIME_ZONE;

export default defineConfig({
  test: {
    // The host's budget, not every core (ADR 0047).
    maxWorkers: heavyJobCpus(),
    // Hung, not slow (scripts/lib/heavy.mjs).
    testTimeout: TEST_HANG_LIMIT_MS,
    hookTimeout: TEST_HANG_LIMIT_MS,
    // heavy-run's too inside one of its jobs: the host shows how far the tests are,
    // each file by its name in the test catalog.
    reporters: vitestReporters(process.env, 'api'),
    // An optional module's own tests sit in its folder (api/modules/*/test).
    include: ['test/**/*.test.ts', 'modules/*/test/**/*.test.ts'],
    // Keeps every test off the user's real state directory, and supertest's
    // calls on the test's own app, never another program's port (see the files).
    setupFiles: ['test/setup-state-dir.ts', 'test/setup-loopback.ts', 'test/setup-command-path.ts'],
    // Hestia's stores (registry, notes, tag index) are tested for how they
    // behave when a write fails or is still in flight, by mocking
    // node:fs/promises; the writes themselves happen inside the package,
    // which only sees that mock when it's inlined.
    server: { deps: { inline: ['@maderaojen/json-file-store'] } },
  },
});
