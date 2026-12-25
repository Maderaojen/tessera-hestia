# Backend release signatures

- Updated: 2026-11-17
- 中文：[release-signing.md](release-signing.md)

Backend bundles carry an RSA/SHA-256 detached signature of `SHA256SUMS`.
The installer verifies `SHA256SUMS.sig` before trusting a checksum, unpacking,
or executing any bundle. There is no unsigned fallback: a release without a
signature, or with one that doesn't verify, stops the installer. Native app
update keys are a separate trust domain and are not reused.

## The release public key

The SHA-256 fingerprint (of the DER form) of the current release public key
(RSA 3072):

```
63decd33da1896e188725c3264e0778b7bcaf32c2d52b3e1ff1b81dfa757084a
```

The same fingerprint and key are also on the Hestia website, outside GitHub:
<https://hestia.maderaojen.me/release-key.txt>. The website isn't served from
GitHub, so someone who only has the GitHub account can't change it: use it to
check the key in `install.sh` independently (see "For a stronger guarantee"
below), and don't install when the two differ.

The key is written in `install.sh` (`EMBEDDED_RELEASE_PUBLIC_KEY`). The
installer uses, in this order:

1. the file `HESTIA_RELEASE_PUBLIC_KEY` names;
2. `$HESTIA_HOME/release-public.pem` (default
   `~/.local/share/hestia/release-public.pem`), when there is one; it says so
   in one line when it isn't the key in `install.sh`;
3. the key in `install.sh`. On a first install, with no key file yet, it is
   saved as `$HESTIA_HOME/release-public.pem` once the release verifies
   (mode 644, in a folder only its owner can write), and later upgrades go by
   that file. Upgrades never change it.

## What the one-line install trusts

The one-line install (`curl -fsSL …/install.sh | sh`) trusts **the
`install.sh` downloaded over HTTPS from GitHub**, with the key written in it.
If the GitHub account or repository is compromised, an attacker can change
the installer and the key together, or have the installer skip every check;
the bundle signatures can't stop that. By default the release private key is
kept only on the computer the maintainer releases from, never in a GitHub
repository secret (see "Maintainers"); when GitHub Actions signs instead, the
key lives only in a protected Environment, and every signing needs the
maintainer's approval.

What the signatures do stop:

- a bundle or `SHA256SUMS` swapped on the Release's assets or on a mirror
  (`HESTIA_DOWNLOAD_BASE`) alone;
- an older release's signed files served in a newer version's place: the
  signed `SHA256SUMS` names the bundle (`hestia-vX.Y.Z.tar.gz`), the installer
  only takes the line for the version it installs, and the bundle's
  `.hestia-release` must be that version too; an upgrade started from the app
  only takes a version newer than the installed one;
- an upgrade run by an installer that already has its key: the local key
  file, or an installer you kept, doesn't start trusting a new key because a
  new Release carries one.

For a stronger guarantee, don't hand the downloaded script straight to `sh`:

- Download `install.sh`, read it, and check the fingerprint of its key through
  another channel (<https://hestia.maderaojen.me/release-key.txt>, outside
  GitHub; the `~/.local/share/hestia/release-public.pem` of a machine that is
  already installed; someone you trust):

  ```bash
  sed -n '/-----BEGIN PUBLIC KEY-----/,/-----END PUBLIC KEY-----/p' install.sh \
    | sed "s/^EMBEDDED_RELEASE_PUBLIC_KEY='//; s/'\$//" \
    | openssl pkey -pubin -outform DER | openssl dgst -sha256
  ```

- Or provide the key file yourself: a public key whose fingerprint you checked,
  at `$HESTIA_HOME/release-public.pem` or named by `HESTIA_RELEASE_PUBLIC_KEY`.
- Keep an installer you checked, and upgrade with it
  (`HESTIA_VERSION=vX.Y.Z sh install.sh`).

Signatures authenticate bytes, not freshness: an explicitly selected older
signed version remains installable; without a version given, the installer
never goes back to an older one. Which version is the newest comes from
GitHub: an attacker who can block or change that answer can keep a machine on
the version it has (never an older one). Every download is HTTPS (TLS 1.2 or
newer, no redirect to another protocol), and `HESTIA_DOWNLOAD_BASE` and
`HESTIA_RELEASES_API` only take `https://` (or `file://`, for testing).

## Rotating the key

The new public key goes into `EMBEDDED_RELEASE_PUBLIC_KEY` in `install.sh`, in
the same commit as the first release signed with the new private key; the
fingerprint in this document and `release-key.txt` on the website change with
it.

Machines that are already installed don't trust the new key on their own:
check the new fingerprint with the current trust root or another independent
channel, explicitly replace the local `release-public.pem` (or
`HESTIA_RELEASE_PUBLIC_KEY`), then upgrade. Never automatically trust a new key
that comes with a bundle or a Release.

## Maintainers: signing and publishing

- The private key is RSA 3072 (`openssl genpkey -algorithm RSA -pkeyopt
  rsa_keygen_bits:3072`), kept outside the repository and backed up safely; it
  never ships. On the Mac the maintainer releases from it is in the macOS
  login Keychain, not a plain file: the item trusts no application, so macOS
  asks every time it is read. A release takes it out only for the signing,
  into a temporary folder only its owner can read, deleted right after; while
  the release builds and tests (which runs the dependencies' code) the key is
  in no file.
- Publishing sets `HESTIA_RELEASE_SIGNING_KEY` (the private key) and
  `HESTIA_RELEASE_PUBLIC_KEY` (the public key). Before changing anything, the
  release script checks that both are there, that they are a pair, and that
  the key written in `install.sh` at the commit being published is this one
  (otherwise the installer it publishes couldn't verify its own Release); any
  mismatch stops it.
- The release script puts the key's fingerprint and the one-line install in
  the Release notes.
- By default releases are published and signed on the maintainer's own
  computer, and the private key is only there, never in any repository's
  secrets.
- When GitHub Actions publishes instead, building, signing and publishing are
  separate jobs: the build and its tests (which run the dependencies' code)
  get no key or token; the signing job runs `openssl` only, its private key is
  a secret of the protected Environment `release-signing`, which runs only once
  the maintainer approves it, and it only signs a `SHA256SUMS` of this
  version's bundle and this tag's `install.sh`; the publishing job checks the
  signature with the key in `install.sh`, and every file's SHA-256, before it
  pushes and creates the Release. The maintainer's GitHub account is then
  still part of what you trust (two-factor authentication, tokens scoped to a
  single repository).
- A dry run without keys is for review only: its artifacts are unsigned, and
  the installer won't accept them.
