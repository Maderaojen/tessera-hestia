// A git remote's address in one form, so the same repository is recognised
// on every host (docs/specs/peer-dialogue.md 決定 3): the projects of two
// hosts are the same project when their roots' remotes are equal. Pure.
//
//   <user> at github-work:Org/app.git (an ssh alias) → github.com/Org/app
//   https://<user>:<token> at github.com/Org/app/ → github.com/Org/app
//
// Trimmed; scheme, user and password, port, a trailing `/` and `.git` left
// out; the host in lower case, an ssh alias `github-<name>` read as
// github.com (~/.ssh/config's aliases for accounts). The path keeps its case.
// The result read again is itself.

/** The address as `<host>/<path>`; null when it isn't one (empty, a local path, no repository path). */
export function normalizeGitRemote(remote: string): string | null {
  const text = remote.trim();
  if (!text) return null;
  let host: string;
  let repoPath: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    let url: URL;
    try { url = new URL(text); } catch { return null; }
    if (url.protocol === 'file:') return null;
    host = url.hostname;
    repoPath = decodeURIComponent(url.pathname);
  } else {
    const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(text);
    // Or already in this form (peer.json keeps it so): a host with a dot, then the path.
    const plain = /^([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\/(.+)$/.exec(text);
    const found = scp ?? plain;
    if (!found) return null;
    host = found[1]!;
    repoPath = found[2]!;
  }
  host = host.toLowerCase();
  if (!host) return null;
  if (/^github-[a-z0-9._-]+$/.test(host)) host = 'github.com';
  const parts = repoPath.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  if (!parts.length || parts.some((part) => part === '.' || part === '..')) return null;
  return `${host}/${parts.join('/')}`;
}
