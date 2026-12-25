import { git } from './run.js';

/**
 * Makes `folder` a git repository: `git init` with no options, so the
 * first branch's name is whatever the user's git config says (a new
 * project's root, POST /projects; docs/plans/project-roots.md B6).
 */
export async function initRepo(folder: string): Promise<void> {
  await git(folder, ['init', '--quiet']);
}
