# shellcheck shell=bash
#
# The tools Hestia needs, put in this user's own folders when the
# machine's are missing or too old — never root (ADR 0078 §2,
# docs/plans/install-no-root.md). For now tmux; Node.js moves here next.
#
# Sourced by scripts/install.sh after its platform module; the local-mode
# and SSH installs source it the same way. It needs what install.sh
# defines before (msg, note, ok, warn, die, have; LOG_FILE and BIN_DIR when
# set) and the platform's platform_sha256_available, platform_sha256_check
# and platform_conda_subdir.
#
#   ensure_user_tmux [KEPT_DIR]   sets TMUX_BIN (the tmux to use) and
#                                 TMUX_DIR (its folder when it is this
#                                 install's own, put first on PATH; empty
#                                 for the machine's). KEPT_DIR: the
#                                 HESTIA_TMUX_DIR an earlier run wrote.
#   remove_user_tmux_link         --uninstall: the ~/.local/bin/tmux link,
#                                 when it is ours
#
# bash 3.2 (macOS's /bin/bash): no associative arrays, no ${var,,}.

USER_TOOLS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=tmux.pin
. "$USER_TOOLS_DIR/tmux.pin"
# Beside the program and the downloaded Node.js (HESTIA_HOME).
TMUX_HOME="${HESTIA_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/hestia}/tmux"

# tmux_version_of TMUX — what `TMUX -V` says after "tmux ": 3.8, 3.3a,
# next-3.9, master. Nothing when it doesn't run.
tmux_version_of() {
  "$1" -V 2>/dev/null | sed -n 's/^tmux //p' | head -n 1
}

# tmux_version_ok VERSION [MINIMUM] — whether VERSION is MINIMUM
# (TMUX_PIN_MINIMUM) or newer. A build from git (master, openbsd-7.6) is
# taken as new; a next-X.Y as X.Y.
tmux_version_ok() {
  local v="${1#next-}" min="${2:-$TMUX_PIN_MINIMUM}" vmaj vmin mmaj mmin
  case "$v" in
    "") return 1 ;;
    [0-9]*) ;;
    *) return 0 ;;
  esac
  vmaj="${v%%.*}"; vmaj="${vmaj%%[!0-9]*}"
  case "$v" in *.*) vmin="${v#*.}"; vmin="${vmin%%[!0-9]*}" ;; *) vmin=0 ;; esac
  mmaj="${min%%.*}"
  case "$min" in *.*) mmin="${min#*.}"; mmin="${mmin%%[!0-9]*}" ;; *) mmin=0 ;; esac
  [ "${vmaj:-0}" -gt "$mmaj" ] || { [ "${vmaj:-0}" -eq "$mmaj" ] && [ "${vmin:-0}" -ge "${mmin:-0}" ]; }
}

# real_path PATH — PATH with every link followed (readlink -f, which
# macOS 12.3+ has too).
real_path() {
  readlink -f "$1" 2>/dev/null || printf '%s' "$1"
}

# Whether PATH (a tmux) is the copy this script installs.
tmux_is_ours() {
  case "$(real_path "$1")" in "$(real_path "$TMUX_HOME")"/*) return 0 ;; *) return 1 ;; esac
}

# Whether LINK is the ~/.local/bin/tmux link this script makes (even while
# what it leads to is gone).
tmux_link_is_ours() {
  [ -L "$1" ] && [ "$(readlink "$1")" = "$TMUX_HOME/current/bin/tmux" ]
}

use_tmux_dir() {
  TMUX_DIR="$1"
  TMUX_BIN="$1/tmux"
  case ":$PATH:" in *":$1:"*) ;; *) PATH="$1:$PATH" ;; esac
  export PATH
}

ensure_user_tmux() {
  local kept="${1:-}" found version
  TMUX_DIR="" TMUX_BIN="" TMUX_MACHINE_HAS=0
  found="$(command -v tmux 2>/dev/null || true)"
  if [ -n "$found" ] && ! tmux_is_ours "$found" && ! tmux_link_is_ours "$found"; then TMUX_MACHINE_HAS=1; fi
  # The one an earlier run chose: kept, so the tmux server that is running
  # and the client talking to it stay the same program. Ours moves to the
  # pinned version; one named by hand only has to be recent enough.
  if [ -n "$kept" ] && [ -x "$kept/tmux" ]; then
    version="$(tmux_version_of "$kept/tmux")"
    if tmux_is_ours "$kept/tmux"; then
      if [ "$version" = "$TMUX_PIN_VERSION" ]; then
        use_tmux_dir "$kept"
        return 0
      fi
      note "$(msg install.tmux.updating version "${version:-?}" latest "$TMUX_PIN_VERSION")"
      download_user_tmux
      return 0
    elif tmux_version_ok "$version"; then
      use_tmux_dir "$kept"
      return 0
    fi
  fi
  # The machine's, when recent enough (our own ~/.local/bin link isn't).
  if [ "$TMUX_MACHINE_HAS" = 1 ]; then
    version="$(tmux_version_of "$found")"
    if tmux_version_ok "$version"; then
      TMUX_BIN="$found"
      return 0
    fi
    note "$(msg install.tmux.tooOld version "${version:-?}" path "$found" wanted "$TMUX_PIN_MINIMUM")"
  else
    note "$(msg install.tmux.missing)"
  fi
  # Ours from an earlier run whose .env didn't say so (a lost .env, or a
  # second install on this machine).
  if [ -x "$TMUX_HOME/current/bin/tmux" ] && [ "$(tmux_version_of "$TMUX_HOME/current/bin/tmux")" = "$TMUX_PIN_VERSION" ]; then
    use_tmux_dir "$TMUX_HOME/current/bin"
    link_user_tmux
    return 0
  fi
  download_user_tmux
}

# Downloads micromamba (checked against tmux.pin's SHA-256 before it runs)
# and has it install the pinned tmux from conda-forge alone, into
# TMUX_HOME/<version>, then points current at it. Older versions stay
# beside it: a tmux server started from one keeps running.
download_user_tmux() {
  local subdir key sha tmp prefix version log="${LOG_FILE:-/dev/null}"
  have curl || die "$(msg install.tmux.noCurl)"
  platform_sha256_available || die "$(msg install.tmux.noSha256sum)"
  subdir="$(platform_conda_subdir)" || die "$(msg install.tmux.unsupportedCpu arch "$(uname -m)")"
  key="$(printf '%s' "$subdir" | tr '-' '_')"
  eval "sha=\${MICROMAMBA_PIN_SHA256_$key:-}"
  [ -n "$sha" ] || die "$(msg install.tmux.unsupportedCpu arch "$subdir")"

  tmp="$(mktemp -d "${TMPDIR:-/tmp}/hestia-tmux.XXXXXX")"
  note "$(msg install.tmux.downloading version "$TMUX_PIN_VERSION")"
  curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 --max-time 300 "$MICROMAMBA_PIN_URL_BASE/$MICROMAMBA_PIN_VERSION/micromamba-$subdir" -o "$tmp/micromamba" \
    || { rm -rf "$tmp"; die "$(msg install.tmux.downloadFailed)"; }
  (cd "$tmp" && printf '%s  %s\n' "$sha" micromamba | platform_sha256_check) \
    || { rm -rf "$tmp"; die "$(msg install.tmux.badChecksum)"; }
  chmod 755 "$tmp/micromamba"

  # Straight into its final folder: a conda package records the folder it
  # was installed in, so it can't be moved afterwards. The package cache
  # (root prefix) is thrown away with tmp; no conda settings of the user's
  # are read (--no-rc), and no channel but conda-forge.
  prefix="$TMUX_HOME/$TMUX_PIN_VERSION"
  rm -rf "$prefix"
  mkdir -p "$TMUX_HOME"
  if ! "$tmp/micromamba" create --yes --no-rc --root-prefix "$tmp/root" --prefix "$prefix" \
      --override-channels --channel "$TMUX_PIN_CHANNEL" "$TMUX_PIN_CONDA_SPEC" >>"$log" 2>&1; then
    rm -rf "$tmp" "$prefix"
    die "$(msg install.tmux.installFailed log "$log")"
  fi
  rm -rf "$tmp"
  version="$(tmux_version_of "$prefix/bin/tmux")"
  if [ "$version" != "$TMUX_PIN_VERSION" ]; then
    rm -rf "$prefix"
    die "$(msg install.tmux.notWorking path "$prefix/bin/tmux" version "${version:-?}" wanted "$TMUX_PIN_VERSION")"
  fi
  ln -sfn "$TMUX_PIN_VERSION" "$TMUX_HOME/current"
  ok "$(msg install.tmux.installed version "$version" dir "$TMUX_HOME")"
  use_tmux_dir "$TMUX_HOME/current/bin"
  link_user_tmux
}

# A plain `tmux` in a terminal (tmux -L hestia attach) finds ours too —
# only on a machine with no tmux of its own, which stays the one people get.
link_user_tmux() {
  local bin="${BIN_DIR:-$HOME/.local/bin}"
  [ "$TMUX_MACHINE_HAS" = 0 ] || { note "$(msg install.tmux.machineKept path "$TMUX_BIN")"; return 0; }
  if { [ -e "$bin/tmux" ] || [ -L "$bin/tmux" ]; } && ! tmux_link_is_ours "$bin/tmux"; then
    return 0
  fi
  mkdir -p "$bin"
  ln -sfn "$TMUX_HOME/current/bin/tmux" "$bin/tmux"
}

remove_user_tmux_link() {
  local bin="${BIN_DIR:-$HOME/.local/bin}"
  if tmux_link_is_ours "$bin/tmux"; then
    rm -f "$bin/tmux"
    say "$(msg install.uninstall.removed path "$bin/tmux")"
  fi
  [ -d "$TMUX_HOME" ] && say "$(msg install.uninstall.tmuxCopyLeft dir "$TMUX_HOME")"
  return 0
}
