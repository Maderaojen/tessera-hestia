// Where Hestia's public releases are: the public repo (its guides and
// release notes) and the latest release's
// files beside the one-line installer (install.sh, the release key's
// signatures). The one place they are spelled for the backend and the app:
// the host's own upgrade (api/src/extensions/host-install/service.ts), the
// install line and a remote
// install read it.

export const PUBLIC_REPO_URL = 'https://github.com/maderaojen/tessera-hestia';

/** The latest release's files, beside install.sh. */
export const RELEASE_DOWNLOAD_BASE = `${PUBLIC_REPO_URL}/releases/latest/download`;
