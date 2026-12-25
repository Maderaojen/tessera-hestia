# shellcheck shell=bash
#
# macOS: the backend as a launchd LaunchAgent (~/Library/LaunchAgents), in
# the logged-in user's GUI session, and the Tailscale app's own CLI.
# Sourced by scripts/install.sh, which calls only the platform_* functions
# listed there.
#
# Why a LaunchAgent and not a LaunchDaemon: an agent runs inside the GUI
# login session, so everything started from it — the tmux server, and every
# CLI in it — reaches the login Keychain and the Xcode accounts (a session
# building an iOS app needs them; outside it, xcodebuild says "No
# Accounts"). The price: it runs only while the user is logged in, so an
# always-on Mac wants automatic login
#.
#
# bash 3.2 (macOS's /bin/bash): no associative arrays, no ${var,,}, and
# ${NAME} — braces — next to non-ASCII text.

PLATFORM_ID=darwin
LAUNCHD_DOMAIN="gui/$(id -u)"
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
# A launchd label is reverse-DNS by convention: this one plus --service-name.
LAUNCHD_LABEL_PREFIX="me.maderaojen."
SERVICE_LOG_DIR="$HOME/Library/Logs/Hestia"
# The Tailscale app's CLI, when it isn't linked onto PATH (the app's
# Settings → "Install CLI" puts a /usr/local/bin/tailscale wrapper there).
TS_MAC_APP_CLI="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
# The launcher the service runs node under (platform_service_launcher): its
# source beside this module, and its home, one per service, at a path no
# upgrade of node or of Hestia moves.
LAUNCHER_SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/macos-launcher/launcher.c"
LAUNCHER_HOME="$HOME/Library/Application Support/Hestia"
LAUNCHER_EXE_NAME="hestia-host"

platform_service_configure() {
  local name="${1%.service}"
  name="${name%.plist}"
  name="${name#"$LAUNCHD_LABEL_PREFIX"}"
  [[ "$name" =~ ^[A-Za-z0-9_.@-]+$ ]] || die "$(msg install.option.badServiceName name "$1")"
  SERVICE_BASE_NAME="$name"
  SERVICE_NAME="$LAUNCHD_LABEL_PREFIX$name"
  SERVICE_FILE="$LAUNCH_AGENTS_DIR/$SERVICE_NAME.plist"
  SERVICE_LOG="$SERVICE_LOG_DIR/$name.log"
  LAUNCHER_DIR="$LAUNCHER_HOME/$name"
  LAUNCHER_APP="$LAUNCHER_DIR/Hestia.app"
  LAUNCHER_EXE="$LAUNCHER_APP/Contents/MacOS/$LAUNCHER_EXE_NAME"
  # What the installed launcher was built from (launcher_fingerprint), and
  # with which signing identity; beside the bundle, never inside it (a file
  # there would break its signature).
  LAUNCHER_STAMP="$LAUNCHER_DIR/launcher.stamp"
  SERVICE_LAUNCHER_EXE="" SERVICE_LAUNCHER_APP=""
}

# The user's GUI session is where the agent lives: none over a plain ssh
# login to a Mac nobody is logged in to at the screen.
platform_service_available() {
  have launchctl && launchctl print "$LAUNCHD_DOMAIN" >/dev/null 2>&1
}

platform_service_unavailable_warn() {
  warn "$(msg install.darwin.noGui user "$USER" domain "$LAUNCHD_DOMAIN")"
}

platform_service_working_dir() {
  plutil -extract WorkingDirectory raw -o - "$SERVICE_FILE" 2>/dev/null || true
}

# The agent's life, as launchd sees it — one of:
#   missing    no plist
#   unloaded   a plist launchd doesn't have (not bootstrapped, or no GUI session)
#   running    loaded, with a process
#   stopped    loaded, no process, never failed (or exited 0)
#   failed     loaded, no process, last exit non-zero (KeepAlive retries it)
# install: any → write the plist; loaded → bootout; → bootstrap (RunAtLoad
# starts it). remove: loaded → bootout; then delete the plist.
launchd_job_state() {
  [ -f "$SERVICE_FILE" ] || { printf missing; return 0; }
  local info state last
  info="$(launchctl print "$LAUNCHD_DOMAIN/$SERVICE_NAME" 2>/dev/null)" || { printf unloaded; return 0; }
  state="$(printf '%s\n' "$info" | awk -F' = ' '/^\tstate = / { print $2; exit }')"
  last="$(printf '%s\n' "$info" | awk -F' = ' '/^\tlast exit code = / { print $2; exit }')"
  if [ "$state" = running ]; then
    printf running
  else
    case "$last" in
      ''|0|'(never exited)') printf stopped ;;
      *) printf failed ;;
    esac
  fi
}

launchd_loaded() {
  launchctl print "$LAUNCHD_DOMAIN/$SERVICE_NAME" >/dev/null 2>&1
}

# bootout returns before launchd has quite let go; bootstrapping again
# too soon fails with "Bootstrap failed: 5: Input/output error".
launchd_bootout() {
  launchctl bootout "$LAUNCHD_DOMAIN/$SERVICE_NAME" >>"$LOG_FILE" 2>&1 || return 1
  local i
  for i in $(seq 20); do launchd_loaded || return 0; sleep 0.5; done
  return 0
}

# xml_escape TEXT — TEXT safe inside a plist <string>.
xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  printf '%s' "$s"
}

# A UTF-8 LANG for the agent: this shell's, when it is one.
service_lang() {
  case "${LC_ALL:-${LANG:-}}" in
    *.UTF-8|*.utf8|*.UTF8|*.utf-8) printf '%s' "${LC_ALL:-$LANG}" ;;
    *) printf en_US.UTF-8 ;;
  esac
}

# The launcher, when there is one, goes before node in ProgramArguments:
# launchd runs it, and it runs node as its child (launcher.c). Whole lines,
# each ending in a newline (a command substitution would drop the last).
plist_launcher_lines() {
  [ -n "$SERVICE_LAUNCHER_EXE" ] || return 0
  printf '%s\n' \
    '    <!-- Node runs under this app, the program macOS keeps the folder' \
    '         permissions against: a new node is not asked again' \
    '         (macos.tcc.new-node-asks-again). -->' \
    "    <string>$(xml_escape "$SERVICE_LAUNCHER_EXE")</string>"
}

# Which app the job belongs to, for the system's background items list and
# its privacy decisions (launchd.plist AssociatedBundleIdentifiers, macOS 13+;
# older ones ignore it).
plist_associated_lines() {
  [ -n "$SERVICE_LAUNCHER_APP" ] || return 0
  printf '%s\n' \
    '  <key>AssociatedBundleIdentifiers</key>' \
    '  <array>' \
    "    <string>$(xml_escape "$SERVICE_NAME")</string>" \
    '  </array>'
}

write_plist() {
  mkdir -p "$LAUNCH_AGENTS_DIR" "$SERVICE_LOG_DIR"
  local launcher_lines associated_lines
  launcher_lines="$(plist_launcher_lines)" associated_lines="$(plist_associated_lines)"
  [ -z "$launcher_lines" ] || launcher_lines="$launcher_lines"$'\n'
  [ -z "$associated_lines" ] || associated_lines="$associated_lines"$'\n'
  # An XML comment may not hold "--".
  local origin="$API_DIR/scripts/install.sh"
  origin="${origin//--/- -}"
  cat >"$SERVICE_FILE" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!-- $UNIT_MARKER ($(xml_escape "$origin")) — re-run it to change this file. -->
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$SERVICE_NAME")</string>
  <!-- Absolute node path, and the PATH of the shell that installed it: an
       agent gets neither nvm's PATH nor the AI CLIs' install locations.
       --max-old-space-size caps node's own heap, not the job's other
       processes (the tmux server and every CLI are among them).
       env-file, not env-file-if-exists: without its settings the service
       must fail, not start with no account. -->
  <key>ProgramArguments</key>
  <array>
${launcher_lines}    <string>$(xml_escape "$NODE_BIN")</string>
    <string>--max-old-space-size=${SERVICE_HEAP_CEILING_MB}</string>
    <string>--env-file=.env</string>
    <string>dist/src/main.js</string>
  </array>
${associated_lines}  <key>WorkingDirectory</key>
  <string>$(xml_escape "$API_DIR")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml_escape "$PATH")</string>
    <!-- launchd gives an agent no locale; tmux, asked by the API, then
         prints control characters as "_" and non-ASCII text may suffer.
         The installer's own UTF-8 locale, else en_US.UTF-8. -->
    <key>LANG</key>
    <string>$(xml_escape "$(service_lang)")</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <!-- Restarted when it fails, as systemd's Restart=on-failure. -->
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <!-- The API starts the tmux server itself. When the job stops, launchd
       would otherwise kill its whole process group; abandoning it leaves
       the tmux server and every session in it running (systemd's
       KillMode=process). -->
  <key>AbandonProcessGroup</key>
  <true/>
  <!-- The app's backend answers a person: never throttled as a background
       job (launchd's Interactive: an app's limits, none). Test jobs run
       lowered (heavy-run, fleet: nice 10 and a QoS clamp); quasar at load
       49–72 under them, 2026-12-12. -->
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$SERVICE_LOG")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$SERVICE_LOG")</string>
</dict>
</plist>
EOF
  plutil -lint "$SERVICE_FILE" >>"$LOG_FILE" 2>&1 || die "$(msg install.darwin.badPlist file "$SERVICE_FILE" log "$LOG_FILE")"
}

# ---- the launcher -----------------------------------------------------------
#
# macOS keeps a privacy permission (Full Disk Access, Documents, removable
# volumes…) against the program responsible for the process asking, and a
# child inherits its parent's (docs/reference/host-platform-caveats.md
# macos.tcc.new-node-asks-again). Run by launchd itself, node is that
# program, and every new node is asked again. So the service runs node under
# a launcher (macos-launcher/launcher.c): a few lines of C, built here into a
# minimal app bundle (bundle id = the job's label, me.maderaojen.<name>) at
# a fixed path, and signed. The system then records the permission against
# that app's identity, which no upgrade of node or of Hestia touches:
#
# - kept as long as its source and Info.plist are unchanged and its
#   signature checks out; node, its path and the backend may all change;
# - signed with this Mac's Developer ID Application certificate when it has
#   one (else Apple Development; HESTIA_LAUNCHER_IDENTITY names another):
#   its designated requirement names the team and the bundle id, not the
#   build, so even a rebuilt launcher keeps the permission. Without one it
#   is signed ad hoc, which names this very build: kept until the launcher
#   itself changes, then asked once more;
# - without a compiler (no Xcode or Command Line Tools: checked with
#   xcode-select, which never offers to install them) or when the build
#   fails, the service runs node directly, as before.

# launcher_display_name — the app's name in System Settings: Hestia, or
# Hestia (<command>) for a second backend on this Mac.
launcher_display_name() {
  if [ -z "${COMMAND_NAME:-}" ] || [ "$COMMAND_NAME" = hestia ]; then printf Hestia; else printf 'Hestia (%s)' "$COMMAND_NAME"; fi
}

launcher_info_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>$(xml_escape "$SERVICE_NAME")</string>
  <key>CFBundleName</key>
  <string>$(xml_escape "$(launcher_display_name)")</string>
  <key>CFBundleDisplayName</key>
  <string>$(xml_escape "$(launcher_display_name)")</string>
  <key>CFBundleExecutable</key>
  <string>$LAUNCHER_EXE_NAME</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <!-- Opened by hand it shows nothing: it only runs what launchd gives it. -->
  <key>LSBackgroundOnly</key>
  <true/>
</dict>
</plist>
EOF
}

# What the launcher is built from: its source and its Info.plist.
launcher_fingerprint() {
  { cat "$LAUNCHER_SOURCE"; launcher_info_plist; } | shasum -a 256 | awk '{ print $1 }'
}

# launcher_identity — the signing identity: HESTIA_LAUNCHER_IDENTITY, else
# this Mac's Developer ID Application, else Apple Development, else - (ad hoc).
launcher_identity() {
  if [ -n "${HESTIA_LAUNCHER_IDENTITY:-}" ]; then printf '%s' "$HESTIA_LAUNCHER_IDENTITY"; return 0; fi
  local found kind
  found="$(security find-identity -v -p codesigning 2>/dev/null || true)"
  for kind in 'Developer ID Application' 'Apple Development'; do
    local name
    name="$(printf '%s\n' "$found" | sed -n "s/.*\"\($kind: .*\)\".*/\1/p" | head -n 1)"
    if [ -n "$name" ]; then printf '%s' "$name"; return 0; fi
  done
  printf -
}

# launcher_designated APP — its designated requirement: what the system
# checks a later launcher against.
launcher_designated() {
  codesign -d -r- "$1" 2>&1 | sed -n 's/^designated => //p'
}

launcher_usable() {
  [ -x "$LAUNCHER_EXE" ] && [ "$(sed -n 1p "$LAUNCHER_STAMP" 2>/dev/null)" = "$1" ] &&
    codesign --verify --strict "$LAUNCHER_APP" >>"$LOG_FILE" 2>&1
}

# launcher_build DIR IDENTITY — DIR/Hestia.app, built and signed; fails on any step.
launcher_build() {
  local dir="$1" identity="$2" app="$1/Hestia.app"
  mkdir -p "$app/Contents/MacOS"
  launcher_info_plist >"$app/Contents/Info.plist"
  plutil -lint "$app/Contents/Info.plist" >>"$LOG_FILE" 2>&1 || return 1
  # Both kinds of Mac (a disk moved to another one), else this one's.
  xcrun cc -O2 -Wall -mmacosx-version-min=11.0 -arch arm64 -arch x86_64 -o "$app/Contents/MacOS/$LAUNCHER_EXE_NAME" "$LAUNCHER_SOURCE" >>"$LOG_FILE" 2>&1 ||
    xcrun cc -O2 -Wall -mmacosx-version-min=11.0 -o "$app/Contents/MacOS/$LAUNCHER_EXE_NAME" "$LAUNCHER_SOURCE" >>"$LOG_FILE" 2>&1 || return 1
  # Not the hardened runtime: nothing here is notarized or downloaded, and
  # it would strip DYLD_* from the environment node is given. A secure
  # timestamp when the network allows one (it keeps a Developer ID
  # signature valid after the certificate expires), none otherwise.
  if [ "$identity" = - ]; then
    codesign --force --sign - "$app" >>"$LOG_FILE" 2>&1 || return 1
  else
    codesign --force --sign "$identity" --timestamp "$app" >>"$LOG_FILE" 2>&1 ||
      codesign --force --sign "$identity" --timestamp=none "$app" >>"$LOG_FILE" 2>&1 || return 1
  fi
  codesign --verify --strict "$app" >>"$LOG_FILE" 2>&1
}

# platform_service_launcher — sets SERVICE_LAUNCHER_EXE and SERVICE_LAUNCHER_APP
# to the launcher the service runs node under, building it when it is
# missing or its source changed; both empty when there is none.
platform_service_launcher() {
  SERVICE_LAUNCHER_EXE="" SERVICE_LAUNCHER_APP=""
  local want identity tmp
  want="$(launcher_fingerprint)"
  if launcher_usable "$want"; then
    SERVICE_LAUNCHER_EXE="$LAUNCHER_EXE" SERVICE_LAUNCHER_APP="$LAUNCHER_APP"
    ok "$(msg install.darwin.launcherKept app "$LAUNCHER_APP")"
    return 0
  fi
  if ! { xcode-select -p >/dev/null 2>&1 && xcrun --find cc >/dev/null 2>&1; }; then
    note "$(msg install.darwin.launcherNoCompiler)"
    return 0
  fi
  identity="$(launcher_identity)"
  mkdir -p "$LAUNCHER_DIR"
  tmp="$(mktemp -d "$LAUNCHER_DIR/.build.XXXXXX")"
  if ! launcher_build "$tmp" "$identity" && [ "$identity" != - ]; then
    # The certificate's key may be out of reach (a locked keychain over SSH).
    warn "$(msg install.darwin.launcherSignFailed identity "$identity" log "$LOG_FILE")"
    identity=-
    rm -rf "$tmp/Hestia.app"
    launcher_build "$tmp" - || { rm -rf "$tmp"; warn "$(msg install.darwin.launcherFailed log "$LOG_FILE")"; return 0; }
  elif ! codesign --verify --strict "$tmp/Hestia.app" >/dev/null 2>&1; then
    rm -rf "$tmp"
    warn "$(msg install.darwin.launcherFailed log "$LOG_FILE")"
    return 0
  fi
  # A new inode, never written over: a running launcher keeps its file.
  rm -rf "$LAUNCHER_APP"
  mv "$tmp/Hestia.app" "$LAUNCHER_APP"
  rm -rf "$tmp"
  printf '%s\n%s\n' "$want" "$identity" >"$LAUNCHER_STAMP"
  SERVICE_LAUNCHER_EXE="$LAUNCHER_EXE" SERVICE_LAUNCHER_APP="$LAUNCHER_APP"
  if [ "$identity" = - ]; then
    ok "$(msg install.darwin.launcherBuiltAdhoc app "$LAUNCHER_APP")"
  else
    ok "$(msg install.darwin.launcherBuilt app "$LAUNCHER_APP" identity "$identity")"
  fi
}

platform_service_install() {
  write_plist
  # A job turned off with `launchctl disable` refuses to bootstrap.
  launchctl enable "$LAUNCHD_DOMAIN/$SERVICE_NAME" >>"$LOG_FILE" 2>&1 || true
  case "$(launchd_job_state)" in
    # Loaded: bootout and bootstrap again, so a changed plist and the new
    # build are both picked up. AbandonProcessGroup means this never
    # touches running tmux sessions.
    running|stopped|failed) launchd_bootout || true ;;
  esac
  run_quiet "$(msg install.darwin.loading name "$SERVICE_NAME")" launchctl bootstrap "$LAUNCHD_DOMAIN" "$SERVICE_FILE"
}

platform_service_status() {
  local state
  if ! platform_service_available; then
    if [ -f "$SERVICE_FILE" ]; then msg install.darwin.statusNoGui name "$SERVICE_NAME"; else msg install.status.serviceMissing name "$SERVICE_NAME"; fi
    return 0
  fi
  state="$(launchd_job_state)"
  case "$state" in
    missing) msg install.status.serviceMissing name "$SERVICE_NAME" ;;
    unloaded) msg install.darwin.statusUnloaded name "$SERVICE_NAME" ;;
    *) msg install.status.serviceState name "$SERVICE_NAME" state "$state" ;;
  esac
}

platform_service_remove() {
  if [ -f "$SERVICE_FILE" ]; then
    if platform_service_available && launchd_loaded; then
      # Stopping only node: AbandonProcessGroup leaves the tmux server and
      # every session in it running.
      launchd_bootout || warn "$(msg install.uninstall.stopFailed)"
    fi
    rm -f "$SERVICE_FILE"
    say "$(msg install.uninstall.removed path "$SERVICE_FILE")"
    if [ -d "$LAUNCHER_DIR" ]; then
      rm -rf "$LAUNCHER_DIR"
      say "$(msg install.uninstall.removed path "$LAUNCHER_DIR")"
    fi
    [ -f "$SERVICE_LOG" ] && note "$(msg install.darwin.logLeft log "$SERVICE_LOG")"
  else
    say "$(msg install.uninstall.noService path "$SERVICE_FILE")"
  fi
  return 0
}

platform_service_log_command() {
  printf 'tail -n 100 %s' "$(printf '%q' "$SERVICE_LOG")"
}

platform_service_follow_command() {
  printf 'tail -f %s' "$(printf '%q' "$SERVICE_LOG")"
}

# No linger here: a LaunchAgent runs while its user is logged in (at the
# screen, or by automatic login) and starts again at the next login.
# Nothing to ask; --no-linger changes nothing. What that means for other
# devices (logging out, a restart, FileVault, sleep, Tailscale at login) is
# said where it matters, with 遠端控制's question at the end
# (scripts/remote-control.ts away): used on this Mac alone, it never does.
platform_keep_running() {
  return 0
}

platform_node_os() {
  printf darwin
}

# shasum (Perl) is part of macOS; sha256sum only of recent releases.
platform_sha256_available() {
  have shasum
}

# conda's name for this Mac, for the tmux of this user's own (user-tools.sh).
platform_conda_subdir() {
  case "$(uname -m)" in
    x86_64) printf osx-64 ;;
    arm64) printf osx-arm64 ;;
    *) return 1 ;;
  esac
}

platform_sha256_check() {
  shasum -a 256 -c --quiet -
}

# ---- tailscale -------------------------------------------------------------

# Only the Tailscale app: it runs tailscaled with the system's blessing, and
# `tailscale serve --https=PORT http://127.0.0.1:…` (proxying, all Hestia
# asks of it) works through its CLI without root. Nothing is downloaded or
# run as a second tailscaled here.
platform_tailscale_pick() {
  local cli
  for cli in "$(command -v tailscale 2>/dev/null || true)" "$TS_MAC_APP_CLI"; do
    [ -n "$cli" ] && [ -x "$cli" ] || continue
    if "$cli" status --json >/dev/null 2>&1; then
      TS_CMD=("$cli")
      return 0
    fi
  done
  return 1
}

platform_tailscale_provide() {
  if have tailscale || [ -x "$TS_MAC_APP_CLI" ]; then
    die "$(msg install.darwin.tailscaleSilent)"
  fi
  die "$(msg install.darwin.tailscaleMissing)"
}

platform_tailscale_serve_failed() {
  warn "$(msg install.darwin.serveFailed)"
}

# The Tailscale app updates itself (its menu, or the App Store); nothing
# here installs or updates it.
platform_tailscale_update() {
  [ "${1:-0}" = 1 ] || return 0
  warn "$(msg install.darwin.tailscaleUpdate)"
  return 1
}

# Full Disk Access for the service (docs/reference/host-platform-caveats.md
# macos.tcc.prompt-blocks): only the person at the Mac can grant it, in
# System Settings, root or not. Granted to the launcher's app when the
# service runs under one (platform_service_launcher), else to its node.
# This says what it is for and what goes without it, asks, and on yes opens
# that page with the program picked out in Finder and its path on the
# clipboard (+ → ⌘⇧G → ⌘V in the list). Asked again only for another
# program, or the launcher signed by another identity (its designated
# requirement): the system keeps the permission against the program, and a
# new one starts without it.
# Declining changes nothing else; Settings › 資料夾權限 in the app shows
# where it stands and opens the page later.
platform_folder_access_offer() {
  local node="$1" state="$2" real marker seen
  if [ -n "${SERVICE_LAUNCHER_APP:-}" ]; then
    real="$SERVICE_LAUNCHER_APP"
    seen="$(printf '%s\n%s' "$real" "$(launcher_designated "$real")")"
  else
    real="$(readlink -f "$node" 2>/dev/null || printf '%s' "$node")"
    seen="$real"
  fi
  marker="$state/folder-access-asked"
  [ "$(cat "$marker" 2>/dev/null)" = "$seen" ] && return 0
  step "$(msg install.folderAccess.title)"
  say "$(msg install.folderAccess.what)"
  say "$(msg install.folderAccess.without)"
  # Not a setting kept in .env: a re-run keeping its settings (INTERACTIVE
  # off) still asks it, as long as there is a terminal and no --yes.
  if [ "${CAN_ASK:-$INTERACTIVE}" = 0 ]; then
    note "$(msg install.folderAccess.later command "$COMMAND_NAME")"
    return 0
  fi
  if INTERACTIVE=1 confirm "$(msg install.folderAccess.ask)" n; then
    open 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles' 2>/dev/null || true
    open -R "$real" 2>/dev/null || true
    printf '%s' "$real" | pbcopy 2>/dev/null || true
    say "$(msg install.folderAccess.how)"
    link "$real"
    note "$(msg install.folderAccess.check command "$COMMAND_NAME")"
  else
    note "$(msg install.folderAccess.later command "$COMMAND_NAME")"
  fi
  mkdir -p "$state" && printf '%s\n' "$seen" > "$marker"
}

# platform_has_desktop — a person at this Mac (its own session, not one over
# SSH): `open` reaches the browser in front of them.
platform_has_desktop() {
  [ -z "${SSH_CONNECTION:-}${SSH_TTY:-}" ]
}
