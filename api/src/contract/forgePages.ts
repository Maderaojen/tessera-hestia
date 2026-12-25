// A forge's pages from a repo's remote address (GitHub's only; null for
// other hosts): the deploy timeline's pull requests, the ledger's pull
// request of a ticket. Pure.

// A remote's GitHub repo (`owner/repo`) from its address (ssh aliases like github-<name> included); null for other hosts.
export function githubRepo(remote: string): string | null {
  const ssh = /^(?:ssh:\/\/)?[^@\s]+@(github(?:\.com|-[A-Za-z0-9._-]+)?)[:/]([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  const https = /^https:\/\/(?:[^@/\s]+@)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  const [owner, repo] = ssh ? [ssh[2], ssh[3]] : https ? [https[1], https[2]] : [];
  return owner && repo ? `${owner}/${repo}` : null;
}

// A pull request's page on GitHub from a remote's address; null for other hosts.
export function pullRequestPage(remote: string, number: number): string | null {
  const repo = githubRepo(remote);
  return repo ? `https://github.com/${repo}/pull/${number}` : null;
}
