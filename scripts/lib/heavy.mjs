// The host's budget for heavy jobs (ADR 0047): how many CPUs a test suite
// may use, and the host-wide queue to run it through. heavy-run
// (the tessera-fleet repo) hands a job HEAVY_JOB_CPUS; without
// it (CI, a host where it isn't installed) a suite takes half the cores.
// The vitest configs, the taps and check-all all read it from here.
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { cpus, getPriority, homedir, setPriority, tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

/** How many CPUs (test workers) a heavy job should use. */
export function heavyJobCpus(env = process.env) {
  const given = Number.parseInt(env.HEAVY_JOB_CPUS ?? '', 10);
  return given > 0 ? given : Math.max(1, Math.floor(cpus().length / 2));
}

/**
 * How long a vitest test (and a hook) may take before it counts as hung: a
 * limit for one that hangs, not a speed check — the tests wait on what they
 * look for, not fixed times. Vitest's 5s let a busy host fail them: a full
 * run's suites side by side drew 1.2s tests past 6s (2026-11-18). The web and
 * api configs both read it.
 */
export const TEST_HANG_LIMIT_MS = 20_000;

/**
 * How long a file's one-time cold load may take: the first import of the
 * whole app (server.js and the modules in api/modules) transforms every
 * route, 14s at load 47 and past 20s with every core busy (2026-12-14,
 * Q-T1311). It goes in a beforeAll (api/test/cold-load.ts) with this limit,
 * so each test is held to TEST_HANG_LIMIT_MS for its own behaviour alone.
 */
export const TEST_COLD_LOAD_LIMIT_MS = 3 * TEST_HANG_LIMIT_MS;

/**
 * How nice a test run is to the rest of the host: heavy-run starts its jobs
 * at this (its NICE), and a run that didn't come through it lowers itself to
 * the same. The dev backend and the SSH server stay at 0, so a host busy
 * with tests still answers the app (2026-11-19: quasar at load 41, Hestia
 * reading the slow answers as a lost connection).
 */
export const TEST_NICENESS = 10;

/**
 * Lowers this process (and what it starts after) to TEST_NICENESS, unless
 * it is already as low: a vitest started by hand or by an agent, outside
 * heavy-run. Never raises it; a platform that can't, left as it is.
 */
export function yieldToTheHost() {
  try {
    if (getPriority() < TEST_NICENESS) setPriority(TEST_NICENESS);
  } catch { /* not allowed or not supported: runs as it is */ }
}

/** `cmd` at TEST_NICENESS (check-all's checks that don't go through heavy-run), where `nice` exists. */
export function niceCommand(cmd, env = process.env) {
  if (process.platform === 'win32' || env.HEAVY_RUN_SLOT) return cmd;
  return ['nice', '-n', String(TEST_NICENESS), ...cmd];
}

/**
 * Which class of work check-all's heavy checks are for heavy-run (host-config
 * heavy-run README "Urgent and slow work"; tessera-fleet docs/specs/fleet.md
 * "急的與慢的"): urgent when someone waits for the result to go on (a turn's
 * checks, before a commit or a push, a deploy), slow for the full run nobody
 * waits on. Passed as HEAVY_RUN_CLASS, which a heavy-run from before classes
 * ignores; heavy-run still treats a command as slow once it ran too long.
 */
export function heavyClass(mode) {
  return mode === 'full' ? 'slow' : 'urgent';
}

/**
 * Which step from a change to dev a job is, for the host's queue page
 * (tessera-fleet ADR 0005: the job's HEAVY_RUN_STAGE; the steps' own text is
 * .fleet/stages.json, named by the project file): `change` checks a turn's or a commit's
 * change, `premerge` the whole project before it is merged (push, a pull
 * request's checks, a deploy's), `e2e` the taps on what is on dev (and the
 * screen catalog shot after a deploy), `scheduled` the nightly full run and
 * its rerun. check-all's modes here; the taps and the daily run set theirs.
 */
export const HEAVY_STAGES = Object.freeze({ change: 'change', premerge: 'premerge', e2e: 'e2e', scheduled: 'scheduled' });

export function heavyStage(mode) {
  if (mode === 'staged' || mode === 'turn') return HEAVY_STAGES.change;
  if (mode === 'full') return HEAVY_STAGES.scheduled;
  return HEAVY_STAGES.premerge;
}

/** `env` with HEAVY_RUN_STAGE set to `stage`, unless it already says one (a caller's own wins). */
export function withHeavyStage(env, stage) {
  return env.HEAVY_RUN_STAGE ? env : { ...env, HEAVY_RUN_STAGE: stage };
}

/**
 * Which submission a job belongs to, for the host's queue page (tessera-fleet
 * web/core/v3.js groupKeyOf: HEAVY_RUN_GROUP): one id per invocation of
 * check-all, run.sh, a rerun or a native rebuild, made once at its start and
 * passed down, so every heavy-run job it sends is one group. A plain id
 * heavy-run takes (`hestia-<kind>-<epoch s>-<pid>`); fleet names its own.
 */
export function heavyGroup(kind, now = Date.now(), pid = process.pid) {
  return `hestia-${kind}-${Math.floor(now / 1000)}-${pid}`;
}

/** `env` with HEAVY_RUN_GROUP a new group of `kind`, unless it already says one (a caller's, fleet's, wins). */
export function withHeavyGroup(env, kind) {
  return env.HEAVY_RUN_GROUP ? env : { ...env, HEAVY_RUN_GROUP: heavyGroup(kind) };
}

/**
 * What a job needs of a host, in fleet's words (tessera-fleet fleet/README
 * "needs": linux, macos, playwright, xcode, android-sdk, rust, …), for
 * HEAVY_RUN_NEEDS: a check of one system (`platform`, Node's name) needs it,
 * one that opens Playwright's browsers (`browsers`) needs playwright.
 * Nothing: runs anywhere.
 */
export function heavyNeeds({ platform = null, browsers = [], needs = [] } = {}) {
  const system = { darwin: 'macos', linux: 'linux', win32: 'windows' }[platform] ?? null;
  return [...(system ? [system] : []), ...(browsers.length ? ['playwright'] : []), ...needs];
}

/** `env` with HEAVY_RUN_NEEDS `needs` (comma list), unless it already says some (a caller's wins) or there are none. */
export function withHeavyNeeds(env, needs) {
  return env.HEAVY_RUN_NEEDS || !needs.length ? env : { ...env, HEAVY_RUN_NEEDS: needs.join(',') };
}

/** heavy-run's path, or null when this host doesn't have it. */
export function heavyRunPath(env = process.env) {
  const found = spawnSync('sh', ['-c', 'command -v heavy-run'], { encoding: 'utf8', env });
  if (found.status === 0 && found.stdout.trim()) return found.stdout.trim();
  const local = path.join(homedir(), '.local', 'bin', 'heavy-run');
  return existsSync(local) ? local : null;
}

/**
 * heavy-run's own exit code for a job that left the queue unstarted because a
 * newer run of the same work replaces it, or its ticket was sent back
 * (tessera-fleet ADR 0006, its README「exit codes」). Not a failure of the
 * change: the newer run gives the answer. 75 is something else: --wait-max ran out.
 */
export const HEAVY_RUN_WITHDRAWN = 79;

/** Why a heavy job didn't run, when heavy-run withdrew it (its code and its own words on stderr); else null. */
export function withdrawnFromQueue(code, output = '') {
  if (code !== HEAVY_RUN_WITHDRAWN || !/heavy-run: withdrawn from the queue/.test(output)) return null;
  return 'withdrawn from the host\'s queue: a newer run of the same work replaces it (heavy-run said why above)';
}

/**
 * `cmd` run through the host's queue: as it is inside a job that already has
 * its slot, or when there is no heavy-run. `waitMax`: seconds it waits for a
 * place before giving up (heavy-run --wait-max; exits 75); 0, as long as it takes.
 */
export function throughHeavyRun(cmd, label, env = process.env, runner = heavyRunPath(env), { waitMax = 0 } = {}) {
  if (env.HEAVY_RUN_SLOT || !runner) return cmd;
  return [runner, '--label', label, ...(waitMax ? ['--wait-max', String(waitMax)] : []), '--', ...cmd];
}

/**
 * Vitest's reporters: the default one, plus heavy-run's when this runs as
 * one of its jobs (HEAVY_RUN_VITEST_REPORTER, so the host's progress page
 * and `heavy-run status` show the tests done); the default alone otherwise.
 * Given the side ('web' | 'api'), inside a job it also gives the reporter
 * each file's name from the test catalog (heavyRunLabels).
 */
export function vitestReporters(env = process.env, side = null) {
  if (!env.HEAVY_RUN_VITEST_REPORTER) return ['default'];
  if (side) heavyRunLabels(side, env);
  return ['default', env.HEAVY_RUN_VITEST_REPORTER];
}

/**
 * Inside a heavy-run job, the names the host's progress page shows for one
 * Vitest root's files (「範圍 › 說明」 from the test catalog,
 * scripts/test-catalog/catalog.mjs): written to a temporary file, removed
 * when the run ends, and named in HEAVY_RUN_LABELS for heavy-run's reporter
 * ({"v":1,"items":{"<path from the root>":{"label","group"}}}). Outside a
 * job nothing; never fails the run (without labels the page shows paths).
 * Returns the file, or null.
 */
export function heavyRunLabels(side, env = process.env, { catalog = loadCatalog, dir = tmpdir() } = {}) {
  if (!env.HEAVY_RUN_VITEST_REPORTER) return null;
  try {
    const { buildCatalog, labelsFor } = catalog();
    const { items } = buildCatalog(undefined, { kinds: [side] });
    const file = path.join(dir, `hestia-heavy-run-labels-${side}-${process.pid}.json`);
    writeFileSync(file, JSON.stringify(labelsFor(side, items)));
    process.once('exit', () => { try { unlinkSync(file); } catch { /* already gone */ } });
    env.HEAVY_RUN_LABELS = file;
    return file;
  } catch {
    return null;
  }
}

// Loaded only inside a job: check-all and the rest of this file don't need it.
// (require of an ES module: synchronous, as Vitest's config is.)
const loadCatalog = () => createRequire(import.meta.url)('../test-catalog/catalog.mjs');

/**
 * Tells heavy-run how far this job is (`heavy-run-event plan|item-start|item-end …`),
 * for a script that isn't a test runner with a reporter (the taps). Nothing
 * outside a heavy-run job, and never fails or stops its caller.
 */
// `timeoutMs`: a report is never worth holding a run up for; tests on a
// busy host pass a longer one.
export function heavyRunEvent(args, env = process.env, timeoutMs = 2000) {
  if (!env.HEAVY_RUN_EVENTS) return;
  // On the PATH, else where heavy-run installs it (as heavyRunPath).
  const options = { stdio: 'ignore', timeout: timeoutMs, env };
  if (spawnSync('heavy-run-event', args, options).error?.code !== 'ENOENT') return;
  const local = path.join(homedir(), '.local', 'bin', 'heavy-run-event');
  if (existsSync(local)) spawnSync(local, args, options);
}
