import { execFileSync } from 'node:child_process';
import path from 'node:path';

// A real git repo for a test: git run with a fixed identity, unsigned
// commits and `main` as the first branch, whatever the host's own git
// config says; a commit made in one call; GitHub stood in for by a bare
// repo with a checkout cloned from it.

const SETTINGS = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main'];

/** git in `cwd`, its output trimmed; stderr kept out of the test's log. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', [...SETTINGS, ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();
}

/** git as above, with `env` as the whole environment (a fixed commit date, say). */
export function gitWithEnv(env: NodeJS.ProcessEnv, cwd: string, ...args: string[]): string {
  return execFileSync('git', [...SETTINGS, ...args], { cwd, stdio: 'pipe', encoding: 'utf8', env }).trim();
}

/** An empty commit in `cwd`; its id. */
export function commit(cwd: string, message: string): string {
  git(cwd, 'commit', '-q', '--allow-empty', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}

/**
 * GitHub (a bare repo `<name>-origin.git` in `dir`) and a checkout of it
 * (`<checkoutName>` in `dir`) whose first commit is on origin's main.
 */
export function originWithCheckout(dir: string, name: string, checkoutName = name): { origin: string; checkout: string; base: string } {
  const origin = path.join(dir, `${name}-origin.git`);
  const checkout = path.join(dir, checkoutName);
  git(dir, 'init', '-q', '--bare', origin);
  git(dir, 'clone', '-q', origin, checkout);
  const base = commit(checkout, 'init');
  git(checkout, 'push', '-q', 'origin', 'HEAD:main');
  return { origin, checkout, base };
}
