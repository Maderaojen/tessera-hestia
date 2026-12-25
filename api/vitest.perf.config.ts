import base from './vitest.config.js';

// Timing budgets measured against the real clock (npm run test:perf): run on
// a quiet host on purpose, never in the default run or a PR's checks, where a
// busy host or a CI job at nice 10 makes them fail for reasons that aren't
// the code (2026-11-20: transcript-latency took 986 ms on a loaded runner).
// The base config with only the perf files (mergeConfig would add to its include, not replace it).
export default { ...base, test: { ...base.test, include: ['test/**/*.perf.ts', 'modules/*/test/**/*.perf.ts'] } };
