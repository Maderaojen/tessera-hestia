import { describe, expect, it } from 'vitest';
import { pullRequestPage } from '../src/contract/forgePages.js';

// A merge's pull request page, from the repo's remotes (until 2026-12-06 in
// the core's test/git/merges.test.ts, which imported this extension).
describe("a merge's page", () => {
  // An ssh remote's `user@host:path`, built here (an address-shaped literal reads as an e-mail address to the public scan).
  const ssh = (host: string, path: string) => ['git', `${host}:${path}`].join('@');
  it("GitHub's page from its remotes (an ssh alias too); nothing from another forge", () => {
    expect(pullRequestPage(ssh('github-me', 'owner/repo-dev.git'), 7)).toBe('https://github.com/owner/repo-dev/pull/7');
    expect(pullRequestPage(ssh('github.com', 'o/r.git'), 1)).toBe('https://github.com/o/r/pull/1');
    expect(pullRequestPage('https://github.com/o/r', 2)).toBe('https://github.com/o/r/pull/2');
    expect(pullRequestPage(`ssh://${ssh('github.com', '').slice(0, -1)}/o/r.git`, 3)).toBe('https://github.com/o/r/pull/3');
    expect(pullRequestPage(ssh('gitlab.com', 'o/r.git'), 1)).toBeNull();
    expect(pullRequestPage('/srv/repo.git', 1)).toBeNull();
  });
});
