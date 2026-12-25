// The environment every vitest test file runs in (web/src/testSetup.ts,
// api/test/setup-state-dir.ts; the time zone also in both vitest.config.ts):
// the same on every host and runner, never the user's own. Single source:
// both sides call this, nothing copies it.
//
// - TZ: one time zone (the owner's, as the hosts'); a GitHub runner is UTC,
//   and 90 test files make dates.
// - TMPDIR: a temp folder of the file's own (htest-*), removed after it:
//   whatever the file or a program it starts makes with os.tmpdir(),
//   mkdtemp or mktemp goes in it, so a test that doesn't remove its own
//   folders leaves nothing in the system's temp (pulsar's /tmp had 11,668
//   entries, 2026-12-12). A run cut short leaves one folder per file, for
//   the host's own temp cleanup. The name is short: a socket a test makes
//   under it stays within macOS's 104 bytes (host-files.test.ts, 100).
// - HOME: a temp folder inside that one: os.homedir(),
//   ~/.claude, ~/.codex, ~/.config are never the real ones (a test read the
//   user's CODEX_HOME and ~/.claude, 2026-11-20). The variables that point
//   elsewhere from the real home (XDG_*, CODEX_HOME, CLAUDE_CONFIG_DIR) are
//   dropped, so everything falls back under it.
// - git: its global settings a file in that home (a name, `main` as the
//   first branch, no signing), the system's not read, and the variables a
//   git hook sets (GIT_DIR, GIT_INDEX_FILE… when the tests run from a hook)
//   dropped: a host's init.defaultBranch, commit.gpgsign or core.hooksPath
//   doesn't change what a test's `git init` and `git commit` do.
// A test that needs its own value still sets it itself (it wins: it runs after).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The time zone tests run in. */
export const TEST_TIME_ZONE = 'Asia/Taipei';

// Pointing outside HOME, or at a repository, from the shell the tests started in.
const DROPPED = [
  'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
  'CODEX_HOME', 'CLAUDE_CONFIG_DIR',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_PREFIX',
  'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
];

const GITCONFIG = `[user]
\tname = Hestia Test
\temail = test@example.com
[init]
\tdefaultBranch = main
[commit]
\tgpgsign = false
[tag]
\tgpgsign = false
`;

// Where the scripts' tests (release-tests.mjs) make their temp folders: one
// folder under the system's temp whose name ends in .noindex, so Spotlight
// leaves the thousands of files they create and delete alone
// (release.test.mjs builds a git repo for each of its ~60 tests; fseventsd
// and mds on quasar, 2026-12-09). Kept between runs; what is in it is each
// test's to remove. Not for vitest: the 21 more characters would push some
// tests' unix sockets past macOS's 104-byte limit.
const UNINDEXED = 'hestia-tests.noindex';

/** Points `env.TMPDIR` (os.tmpdir(), mktemp) at the tests' .noindex folder; returns it. */
export function unindexedTmpdir(env = process.env) {
  const base = env.TMPDIR || os.tmpdir();
  if (path.basename(base.replace(/\/+$/, '')) === UNINDEXED) return base;
  const dir = path.join(base, UNINDEXED);
  mkdirSync(dir, { recursive: true });
  env.TMPDIR = dir;
  return dir;
}

/**
 * Sets `env` (process.env) to the tests' own: TZ, a temp TMPDIR, a temp
 * HOME inside it with its .gitconfig, git's system settings off. Returns
 * { home, tmp, cleanup }: cleanup removes both and puts TMPDIR back.
 */
export function isolateTestEnv(env = process.env) {
  const hadTmpdir = Object.hasOwn(env, 'TMPDIR');
  const before = env.TMPDIR;
  const tmp = mkdtempSync(path.join(env.TMPDIR?.replace(/(.)\/+$/, '$1') || os.tmpdir(), 'htest-'));
  env.TMPDIR = tmp;
  const home = mkdtempSync(path.join(tmp, 'hestia-test-home-'));
  for (const key of DROPPED) delete env[key];
  env.TZ = TEST_TIME_ZONE;
  env.HOME = home;
  env.USERPROFILE = home;
  const gitconfig = path.join(home, '.gitconfig');
  writeFileSync(gitconfig, GITCONFIG);
  env.GIT_CONFIG_GLOBAL = gitconfig;
  env.GIT_CONFIG_NOSYSTEM = '1';
  const cleanup = () => {
    rmSync(tmp, { recursive: true, force: true });
    if (env.TMPDIR !== tmp) return;
    if (hadTmpdir) env.TMPDIR = before;
    else delete env.TMPDIR;
  };
  return { home, tmp, cleanup };
}
