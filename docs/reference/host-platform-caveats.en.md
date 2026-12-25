# Host platform caveats

- Updated: 2026-12-17
- Related: [Install guide](../guides/install.en.md), [CLI version alignment](cli-version-alignment.en.md)
- Chinese version: [host-platform-caveats.md](host-platform-caveats.md)

This list records the exceptions the backend runs into on each operating system (Linux and macOS for now), and those of the platforms the app runs on (iOS's WebKit and Android for now): what you see, why, whether the code can tell, and what to do. Add an entry when you hit a new one; when it is fixed, change its status instead of deleting it, so later changes don't walk back into it.

Each entry's ID is shared with the code's error codes, interface text keys and pre-install checks, so the docs and the code can find each other.

**Status** means:

- **Handled**: the code avoids or fixes it; nothing for you to do.
- **Hinted**: the code notices it and tells you what to do.
- **Recorded**: the code can't notice it yet; this page explains it, with what is planned.

## Summary

| ID | Platform | Status | In one line |
|---|---|---|---|
| [`macos.launchd.no-locale`](#macoslaunchdno-locale) | macOS | Handled | The service has no locale, tmux prints a tab as `_`, and a new conversation stays "starting" |
| [`macos.launchd.bootout-async`](#macoslaunchdbootout-async) | macOS | Handled | Reinstalling a LaunchAgent prints `Bootstrap failed: 5: Input/output error` and the service stays down; running it again right away works |
| [`macos.tcc.prompt-blocks`](#macostccprompt-blocks) | macOS | Partly handled | Touching Documents and similar folders opens a prompt on the Mac; until someone answers, the operation hangs |
| [`macos.tcc.denied-stays`](#macostccdenied-stays) | macOS | Recorded | After "Don't Allow" macOS never asks again and access keeps failing |
| [`macos.tcc.new-node-asks-again`](#macostccnew-node-asks-again) | macOS | Handled | A different Node.js binary has to be allowed again |
| [`macos.service.needs-login`](#macosserviceneeds-login) | macOS | Hinted | The backend runs only while someone is logged in; FileVault rules out automatic login |
| [`macos.power.sleep`](#macospowersleep) | macOS | Hinted | The backend is unreachable while the Mac sleeps |
| [`macos.xcode.no-accounts`](#macosxcodeno-accounts) | macOS | Recorded | Exporting an iOS app from a session fails with `xcodebuild` saying `No Accounts` |
| [`macos.tailscale.app-only`](#macostailscaleapp-only) | macOS | Handled | The Tailscale app can't serve a folder; a separately installed `tailscaled` runs as root |
| [`all.tailscale.port-taken`](#alltailscaleport-taken) | All | Handled | The tailnet HTTPS port is already used by another service |
| [`all.tailscale.serve-cli-json`](#alltailscaleserve-cli-json) | All | Handled | "Share to tailnet" relies on JSON the Tailscale CLI prints, not a documented interface |
| [`web.chromium.local-network-access`](#webchromiumlocal-network-access) | Web (Chromium browsers) | Hinted | A new frontend address can't reach the backend: the browser has to allow "local network access" again |
| [`macos.ps.bsd`](#macospsbsd) | macOS | Handled | BSD `ps` options, columns and time format differ from Linux |
| [`macos.metrics.no-temperature`](#macosmetricsno-temperature) | macOS | Handled | No temperatures without root; host status shows the cooling state only |
| [`macos.metrics.freemem`](#macosmetricsfreemem) | macOS | Handled | `os.freemem()` counts free pages only, so memory always looks nearly full |
| [`macos.tmux.pane-command`](#macostmuxpane-command) | macOS | Handled | tmux names a pane's program by its executable file; Claude Code becomes a version number |
| [`macos.stty.device-flag`](#macossttydevice-flag) | macOS | Handled | BSD `stty` names the device with `-f`, GNU with `-F`; the wrong one leaves a terminal's password prompt unmasked |
| [`macos.bash32.multibyte-var`](#macosbash32multibyte-var) | macOS | Handled | bash 3.2 takes a multibyte character right after a variable as part of its name |
| [`macos.no-sha256sum`](#macosno-sha256sum) | macOS | Handled | There is no `sha256sum` |
| [`macos.nohup.no-console`](#macosnohupno-console) | macOS | Handled | In a background account with no login session, a job started with `nohup` never starts |
| [`linux.stat.f-is-filesystem`](#linuxstatf-is-filesystem) | Linux | Handled | GNU `stat -f` reports the file system, not BSD's "format", so it doesn't give a file's permissions |
| [`linux.umask.group-writable`](#linuxumaskgroup-writable) | Linux | Handled | the umask is `0002` (Debian/Ubuntu's default): an `authorized_keys` a test makes is 664, and the SSH key tests fail |
| [`linux.jvm.localized-socket-errors`](#linuxjvmlocalized-socket-errors) | Linux | Handled | on a host set to another language the JVM words its connect errors in it, and the Android SSH tests don't recognise "refused" |
| [`linux.net.dual-stack-bind`](#linuxnetdual-stack-bind) | Linux | Handled | listening on `::` takes the IPv4 port too: `EADDRINUSE` when another program already listens on `127.0.0.1` at that port |
| [`all.tmux.missing-or-old`](#alltmuxmissing-or-old) | All | Handled | the host has no tmux, or one too old, and no root to install it with the package manager |
| [`linux.systemd.linger-needs-admin`](#linuxsystemdlinger-needs-admin) | Linux | Hinted | turning on linger takes an administrator; without it Hestia stops at logout |
| [`linux.tmux.login-records`](#linuxtmuxlogin-records) | Linux | Handled | tmux writes a `who`/`last` record for every pane; the usage probe and the tests left tens of thousands |
| [`ios.webkit.no-snapshot-gesture-off`](#ioswebkitno-snapshot-gesture-off) | iOS app | Handled | Swiping back from the left edge on Settings shows a white page instead of the page before |
| [`ios.webkit.safe-area-under-keyboard`](#ioswebkitsafe-area-under-keyboard) | iOS app | Handled | While typing the composer sits too far above the keyboard; closing the keyboard, it jumps |
| [`ios.webkit.stale-overflow-scroller`](#ioswebkitstale-overflow-scroller) | iOS app | Handled | Right after opening "New session" (the keyboard coming up) the list won't drag, and a drag puts the keyboard away |
| [`ios.webkit.focus-while-sheet-opens`](#ioswebkitfocus-while-sheet-opens) | iOS app | Handled | The first time the new session's folder menu opens (the keyboard coming up) its list won't drag; tapping elsewhere, then the field again, fixes it |
| [`ios.webkit.held-touch-hover`](#ioswebkitheld-touch-hover) | iOS app | Handled | Scrolling a list shows the row under the finger with a pressed background |
| [`ios.keyboard.bar-paste-stuck-ime`](#ioskeyboardbar-paste-stuck-ime) | iOS app, iOS Safari | Partly handled | After a paste from the bar above the keyboard, Zhuyin stops composing and the next key pastes again |
| [`ios.webkit.no-select-while-typing`](#ioswebkitno-select-while-typing) | iOS app, iOS Safari | Recorded | With the keyboard up, long-pressing text in the chat doesn't start a selection |
| [`ios.webkit.caret-under-fixed-sheet`](#ioswebkitcaret-under-fixed-sheet) | iOS app | Handled | No caret in a bottom sheet's text field, neither when tapped nor while typing |
| [`ios.webkit.stale-caret-in-card`](#ioswebkitstale-caret-in-card) | iOS app | Handled | After a long paste becomes a card, the caret is drawn beside the card, not in the text box |
| [`ios.webkit.file-menu-at-last-touch`](#ioswebkitfile-menu-at-last-touch) | iOS app, iOS Safari | Partly handled | Tapping upload with the keyboard up leaves the menu in mid-air instead of following the text box down |
| [`ios.webkit.long-press-selects-nearby`](#ioswebkitlong-press-selects-nearby) | iOS app, iOS Safari (Android's long-press menu handled the same way) | Partly handled | Long-pressing something with its own menu (a ticket, a session) flashes: the system selects nearby text and it is cleared again |
| [`ios.webkit.layer-dropped-after-slide`](#ioswebkitlayer-dropped-after-slide) | iOS app, iOS Safari | Handled | Opening or closing the phone's sidebar, the magnifier on Home's round search button vanishes for a moment just as the page arrives |
| [`ios.webkit.keyboard-frame-oversized-inset`](#ioswebkitkeyboard-frame-oversized-inset) | iOS app | Handled | At some point (not only on coming back from the background) the whole app grows taller than the screen: the composer and the sidebar's bottom run off it; rotating or opening and closing the keyboard doesn't help, only restarting the app |
| [`ios.keychain.default-access-group`](#ioskeychaindefault-access-group) | iOS app | Handled | With a Keychain group shared with an extension, what the app itself stores could land in the shared group |
| [`ios.app.background-suspends-forwards`](#iosappbackground-suspends-forwards) | iOS app (the Android app later, but the same) | Handled | After switching to another app for a while, a dev server forwarded to the phone no longer opens |
| [`ios.webkit.glass-icon-during-slide`](#ioswebkitglass-icon-during-slide) | iOS (Safari's and the app's WebKit) | Handled | Opening or closing the phone's sidebar, Home's search button lost its magnifier for the whole slide and got it back once it stopped |
| [`android.fcm.notification-skips-app`](#androidfcmnotification-skips-app) | Android app | Handled | With the app in the background, a push carrying notification text is shown by the system, and none of the app's code runs |
| [`android.fcm.plugin-service-internals`](#androidfcmplugin-service-internals) | Android app | Handled | After upgrading the Firebase push plugin, the app's own push code may miss something the plugin newly handles, or a tapped notification may do nothing |
| [`android.recents.pre13-snapshot`](#androidrecentspre13-snapshot) | Android app | Recorded | With the app lock on, Android 12 and earlier may still show the content in recents |
| [`android.webview.no-image-menu`](#androidwebviewno-image-menu) | Android app | Handled | Holding a picture in the full-screen preview offers no "Save image", and the app can't save or share files |
| [`android.webview.frame-navigation-unseen`](#androidwebviewframe-navigation-unseen) | Android app | Partly handled | A file-preview page (or a frame inside it) going to an outside address couldn't be caught by the app, so project files read into it could leave in the address |
| [`macos.keychain.claude-login-expiry`](#macoskeychainclaude-login-expiry) | macOS | Partly handled | Extra (Janus) accounts' Claude login has no expiry reminder; the native account's left-over credentials file made a just-logged-in account ask to log in (handled) |
| [`macos.tailscale.cli-not-on-path`](#macostailscalecli-not-on-path) | macOS desktop app | Handled | An app opened from Finder has no shell PATH, so `tailscale` isn't found |
| [`macos.tailscale.cli-sandbox-writes`](#macostailscalecli-sandbox-writes) | macOS desktop app | Handled | The App Store Tailscale CLI runs in a sandbox: it writes files into its own container, not where you asked |
| [`macos.tailscale.cli-needs-term`](#macostailscalecli-needs-term) | macOS desktop app | Handled | Run from an app opened from the Dock, the Tailscale app's CLI tries to open its window instead and fails, so the host list is always empty |
| [`macos.open-socket-errno`](#macosopen-socket-errno) | macOS | Handled | Node has no name for the error opening a Unix socket gives (`Unknown system error -102`), so it isn't recognised as "not a regular file" |
| [`macos.window.controls-over-page`](#macoswindowcontrols-over-page) | macOS desktop app | Handled | A notice at the window's top (a host that can't be reached, for one) has its text and icon under the traffic lights |
| [`macos.path.no-sbin`](#macospathno-sbin) | macOS | Handled | A service or CI runner whose PATH lacks `/usr/sbin` can't find `lsof`, so what a program holds open can't be seen |
| [`macos.webkit.display-asleep-no-mouse`](#macoswebkitdisplay-asleep-no-mouse) | macOS | Handled | With the display asleep, WebKit in the browser tests and the tap tests gets no mouse, and every check that uses the mouse fails |
| [`android.webview.safe-area-insets`](#androidwebviewsafe-area-insets) | Android app (the iPad app the same way) | Handled | The app runs edge to edge and the desktop layout's top row sat under the status bar; an older WebView's `env()` gives no system bar insets |

## macOS

### `macos.launchd.job-group-killed`

- **Platform**: macOS (a user LaunchAgent such as host-deploy; seen on quasar 2026-11-23)
- **What the user sees**: after a merge reaches dev, the host should run the related taps on main, but no result ever comes; the log stops at `npm ci` ended by `SIGTERM`.
- **Cause**: when launchd ends a job it sends `SIGTERM` to the job's whole process group. A program put in the background from the job with `&` and `disown` is still in that group; ignoring hang-ups doesn't help. macOS has no `setsid` command, so `scripts/lib/detach.sh` didn't start a new session there.
- **How to detect**: `npm error signal SIGTERM` in `~/.local/state/hestia-dev-deploy/verify.log` (or `catalog.log`) right after a deploy finished.
- **How it's handled**: where there is no `setsid`, `detach` uses perl's `POSIX::setsid` to start a new session, out of the job's process group; `scripts/detach.test.mjs` sends `SIGTERM` to the whole group and checks it is still running.
- **Status**: handled (2026-11-23)

### `macos.launchd.bootout-async`

- **Platform**: macOS 26 (Darwin 25), a user LaunchAgent; seen on quasar 2026-12-07 reinstalling the architecture site
- **What the user sees**: rerunning `tools/architecture-site/install.sh` while the service runs prints `Bootstrap failed: 5: Input/output error` and the service stays down; `launchctl bootstrap` again right after works.
- **Cause**: `launchctl bootout` returns before launchd has finished unloading the old job (it waits for the process to end). A `bootstrap` of the same label in that window fails with error 5. It only happens when the machine is busy or the old process ends slowly, hence now and then.
- **How to detect**: after `bootout`, `launchctl print gui/<uid>/<label>` still finds the job.
- **How it's handled**: reinstalls go through `hestia_launchd_bootout` in `scripts/lib/launchd.sh`: after `bootout` it checks `launchctl print` every 0.2 s and bootstraps only once the job is gone; still there after 10 s (`HESTIA_LAUNCHD_WAIT_TIMEOUT`), it stops and prints this ID and what to do instead of trying a `bootstrap` bound to fail. The architecture site's `install.sh`, `scripts/test-schedule.sh` and `scripts/audit-schedule-macos.sh` use it; the backend installer's `launchd_bootout` in `api/scripts/install/platform-darwin.sh` already waited the same way (the installer ships without `scripts/lib`, so it keeps its own copy). `tools/architecture-site/tests/install.test.mjs` tests it against a stand-in `launchctl` that still finds the job for a few checks after bootout.
- **Status**: handled (2026-12-07)

### `macos.launchd.no-locale`

- **Platform**: macOS 26.7, tmux 3.8; first seen 2026-10-20
- **What you see**: a new conversation from the app keeps showing "starting", although Claude Code is already waiting at its prompt in tmux.
- **Why**: a service started by launchd has no locale (no `LANG`). tmux then prints a tab in a `display-message` format as `_`, so the backend could not split "command + tab + pid", never recognised the CLI in the pane, and never confirmed the launch. It doesn't reproduce from a terminal, which has `LANG`.
- **How to detect**: run the same code with the service's environment (`env -i` plus the LaunchAgent's `PATH`).
- **What to do**: handled. The backend asks tmux for "pid, space, command" and splits at the first space; the installer also gives the LaunchAgent a UTF-8 `LANG` (the installing shell's, else `en_US.UTF-8`).
- **Status**: Handled

### `macos.session.away`

- **Platform**: macOS 26.7, Tailscale app (standalone); first seen 2026-11-16
- **What the user sees**: after signing out of macOS on the host, the phone still reaches the host over SSH but Hestia has stopped; after signing in again Hestia is back and Tailscale isn't. After a restart, a Mac with FileVault on needs someone to sign in at the computer itself, and nothing reaches it before that.
- **Cause**: the backend is the user's LaunchAgent (ADR 0035) and runs only while someone is signed in; so does Tailscale's Mac app, which opens by itself only with launch at login turned on in its settings. With FileVault on there is no automatic login. sshd is a system service and needs no sign-in.
- **How it is detected**: `api/src/host-platform/away.ts`: automatic login (`autoLoginUser` in `/Library/Preferences/com.apple.loginwindow`), `fdesetup isactive`, `pmset -g`'s `sleep`, the Tailscale app's `TailscaleStartOnLogin` (`io.tailscale.ipn.macsys` or `io.tailscale.ipn.macos`, an undocumented internal setting).
- **How it is handled**: nothing is promised; it is said as it is (the user: "Don't promise for now. Say it clearly at install (or at pairing)"): the installer lists what applies before asking "Control this computer from your phone?", `hestia connect` before the QR code, and Settings › Remote control has "When it can't connect" while it is on.
- **Status**: said (2026-11-16). When the app reaches the host over SSH but Hestia doesn't answer (`remote_refused`), it asks once over SSH (`launchctl print gui/$(id -u)`); with nobody signed in, the connection status says "Connected over SSH, but nobody is signed in on <host>, so Hestia isn't running: it connects once someone signs in on <host>" (`web/src/features/ssh/transport/whyNoAnswer.ts`, 2026-11-16). A host reached only over Tailscale can't tell why and still says "can't connect".

### `macos.tcc.prompt-blocks`

- **Platform**: macOS 26.7; first seen 2026-10-20
- **What you see**: adding a project or browsing folders does nothing on the phone and keeps spinning. On the Mac's screen, "node would like to access files in your Documents folder" is waiting.
- **Why**: macOS protects Desktop, Documents, Downloads, iCloud Drive and removable or network volumes. The first time the backend (or the tmux and CLIs it starts) touches one of them, macOS asks; until someone answers, that operation waits. Each kind of folder is asked about separately.
- **How to detect**: the folder picker's reads (`api/src/files/fs-browser.ts`) go through `api/src/host-platform/protected-folders.ts`: a read in a protected folder that hasn't finished in 3 seconds is taken as waiting for the prompt. The git panel and files (`api/src/files/repo-paths.ts`), file references in a chat (`api/src/files/session-files.ts`), git's reads of working files (`api/src/git/repo-reader.ts`) and delegation and branch line workspaces (`api/src/spawn/roots.ts`) call `ensure` first: it lists the protected folder itself once (a stat doesn't always prompt, a listing does) and answers `path_permission_pending` while the prompt is still up. Other reads (transcripts, uploads) aren't in protected folders and aren't wired.
- **Seen**: 2026-10-28 on dev, the picker's search walked down from the home folder and each keystroke left one file thread stuck; once all four were, every API that reads a file stopped answering, and the phone's chat kept loading.
- **What to do**:
  - You: on the Mac, add the service's program (the first of the LaunchAgent's `ProgramArguments`, shown by `launchctl print gui/$(id -u)/me.maderaojen.hestia-api`): the `Hestia.app` its launcher is in when there is one (from 2026-12-17, see `macos.tcc.new-node-asks-again`), else `node`, under System Settings → Privacy & Security → Full Disk Access. It won't ask again.
  - At install (2026-10-29): the macOS install script explains and asks after the service starts; on yes it opens the Full Disk Access setting with the service's `node` picked in Finder (its real path, not the `current` link), asking once per `node` (`folder-access-asked` in the state folder). The app's Settings › Folder access shows whether it is allowed (`GET /folder-access`: tries to open `~/Library/Application Support/com.apple.TCC/TCC.db`, which only Full Disk Access can, and never prompts) and can open the setting on the Mac's screen with the path on the Mac's clipboard (`POST /folder-access/show`), so at the Mac it is + → ⌘⇧G → ⌘V. On the Mac, `hestia folder-access` does the same, prints the steps and waits until it is allowed.
  - Planned: a push to go to the Mac and allow it; the other places that read files go through `protected-folders.ts` too. Note that Node has only four background threads for file work: four of them stuck stall the whole backend.
- **Status**: Partly handled (2026-10-28; 2026-10-29 asked at install, shown and opened from Settings): the picker's search no longer goes into protected folders (it lists their names and says protected folders weren't searched); opening one directly lets only one read wait for the prompt at a time and answers `path_permission_pending` after 3 seconds, and the app says to click Allow on the Mac. Not yet: a push notification, prompting right after install, the other places that read files.

### `macos.tcc.denied-stays`

- **Platform**: macOS; first seen 2026-10-20
- **What you see**: one folder can never be read (`Operation not permitted`) and no prompt appears any more.
- **Why**: "Don't Allow" was chosen when asked; macOS keeps that answer and doesn't ask again.
- **How to detect**: on macOS, `EPERM` under a protected folder.
- **What to do**: turn `node` on under System Settings → Privacy & Security → Files and Folders, or use Full Disk Access as above; the app's Settings › Folder access names the program to add and can open the setting on the Mac (2026-10-29). Planned: the backend returns this as a distinct error code, and the app points to that page where a read fails.
- **Status**: Recorded

### `macos.tcc.new-node-asks-again`

- **Platform**: macOS; first seen 2026-10-20
- **What you see**: after an upgrade or reinstall the folder prompts come back.
- **Why**: privacy permissions belong to the *responsible process*, and a child inherits its parent's. With launchd running `node` directly, `node` is that program; upgrading Node.js, switching versions with `nvm` or reinstalling all mean a different `node` (another path or signature), which macOS treats as a new program. The tmux server the backend starts, and every CLI in it, inherit the same responsible program.
- **How to detect**: the code can't tell.
- **What to do** (2026-12-17): the LaunchAgent no longer runs `node` directly but a tiny launcher (`api/scripts/install/macos-launcher/launcher.c`) that starts `node` as its child and stays its parent; the permissions then belong to the launcher, whatever `node` is.
  - The installer (`platform_service_launcher` in `platform-darwin.sh`) builds it with Xcode's Command Line Tools into a minimal app (`~/Library/Application Support/Hestia/<service name>/Hestia.app`, its bundle id the LaunchAgent's label, e.g. `me.maderaojen.hestia-dev-api`) at a fixed path, and signs it; the plist's `ProgramArguments` start with it, then `node`, and `AssociatedBundleIdentifiers` names the app.
  - While its source and Info.plist are unchanged and its signature checks out, running the installer again keeps the same app; upgrading Node.js, switching `nvm` versions or upgrading Hestia never touch it.
  - It is signed with this Mac's Developer ID Application certificate when there is one (else Apple Development; `HESTIA_LAUNCHER_IDENTITY` names another): its designated requirement names only the bundle id and the team, so even a rebuilt launcher keeps the permissions. Without a certificate it is signed ad hoc, which names that very build: only a change to the launcher itself needs allowing once more.
  - The launcher must spawn, not exec, and never disclaim responsibility (`responsibility_spawnattrs_setdisclaim`), or `node` would be the responsible program again. It passes launchd's stop signals on to `node` and ends as `node` did (the same exit code or signal), so `KeepAlive` sees what it saw before. Should the launcher end first, the backend notices its parent changed and stops itself (`api/src/host-platform/host-app.ts`), leaving no `node` holding the port.
  - The app's Settings › Folder access and the installer's question now point at this app; asked again only when its designated requirement changes (another signing identity).
  - Without the Command Line Tools (checked with `xcode-select -p`, which never offers to install them) or when the build fails, the service runs `node` directly as before and the installer says a new Node.js needs allowing again; then using the installer's Node.js and upgrading it only with `--update-node` still applies.
  - Sources: Apple DTS on the developer forums (developer.apple.com/forums/thread/756510, thread/731504): a launchd agent is its own responsible code and should carry `AssociatedBundleIdentifiers`; a child inherits its parent's responsibility unless it disclaims; and the code needs a stable signing identity. Checked on quasar (macOS 26.7) 2026-12-17 with a throwaway launchd job: a child of the launcher has the launcher as its responsible process.
  - The first time the service moves to the launcher, the new app needs allowing once at the Mac (what was given to `node` doesn't carry over). A tmux server already running keeps the program that started it until it restarts.
- **Status**: Handled (2026-12-17; a Mac without the Command Line Tools is as before, and the installer says so)

### `macos.service.needs-login`

- **Platform**: macOS; first seen 2026-10-20
- **What you see**: after the Mac restarts, the phone can't reach this host until someone logs in at the Mac.
- **Why**: the backend is a launchd LaunchAgent, which runs only while its user is logged in. A LaunchAgent rather than a LaunchDaemon (which runs from boot) because only inside the login session do the CLIs in its sessions reach the Keychain and the Xcode accounts. A Mac with FileVault on can't log in automatically.
- **How to detect**: the installer reads the automatic login and FileVault settings.
- **What to do**: the installer explains it. An always-on Mac should log in automatically; with FileVault on, use `sudo fdesetup authrestart` for planned restarts, which unlocks and logs in once after the restart.
- **Status**: Hinted

### `macos.power.sleep`

- **Platform**: macOS; first seen 2026-10-20
- **What you see**: after a while without use, the phone can't reach this host.
- **Why**: a Mac sleeps when idle by default.
- **How to detect**: the installer reads `sleep` from `pmset -g`.
- **What to do**: the installer reminds you; turn off automatic sleep under System Settings → Energy, or prevent sleep on power.
- **Status**: Hinted

### `macos.xcode.no-accounts`

- **Platform**: macOS 26.7, Xcode 27.1; first seen 2026-10-20
- **What you see**: building an iOS app in a session, the archive succeeds and exporting the IPA fails: `error: exportArchive No Accounts`.
- **Why**: `xcodebuild` can't read the account signed in to Xcode, so it can't create an Ad Hoc profile. Seen in two cases: Xcode's account state had gone bad (removing and re-adding it fixed it), and running outside the desktop session, e.g. over ssh (possibly unreadable there; not verified on its own).
- **How to detect**: the build's output.
- **What to do**: in Xcode → Settings → Accounts remove the Apple ID, add it again, quit Xcode and retry. The backend runs as a LaunchAgent, so its sessions live in the logged-in desktop session and avoid the ssh case. An App Store Connect API key with the App Manager role can't stand in for the account (no access to cloud-managed distribution certificates).
- **Status**: Recorded

### `macos.tailscale.app-only`

- **Platform**: macOS, Tailscale 1.104; first seen 2026-10-20
- **What you see**: with a separately installed `tailscaled` (Homebrew, running as root), `tailscale serve` needs root or an operator who can sudo, and the HTTPS certificate may never arrive; with the Tailscale app, serving a folder is refused (sandbox).
- **Why**: the two kinds of Tailscale on macOS have different permission models.
- **How to detect**: on macOS the installer only looks for the Tailscale app's CLI.
- **What to do**: handled. Hestia only uses `tailscale serve` to proxy to a local port (`http://127.0.0.1:…`), which the Tailscale app does without root; on macOS the installer installs no `tailscaled` of its own and, without the app, says to install it.
- **Status**: Handled

### `macos.ps.bsd`

- **Platform**: macOS 26.7; first seen 2026-10-20
- **What you see**: Codex and Agy conversations don't match up, or whether a CLI is still running is "unknown".
- **Why**: BSD `ps -e` means "show the environment", not "every process" (that is `-A`); `comm` is argv[0] (possibly a full path) and is cut to 16 characters unless it is the last column; `lstart` is translated with the locale. macOS has no `/proc` either.
- **How to detect**: tests against macOS's real `ps` output.
- **What to do**: handled. The macOS implementation uses `ps -A`, puts `comm` last and takes its base name, reads times with `LC_ALL=C`, and uses `lsof` instead of `/proc` for open files.
- **Status**: Handled

### `macos.tmux.pane-command`

- **Platform**: macOS 26.7, tmux 3.8; first seen 2026-10-20
- **What you see**: whether a CLI is still running is always "unknown".
- **Why**: tmux on macOS reports `#{pane_current_command}` as the executable file's name the kernel keeps, not argv[0]. Claude Code's executable is named after its version (e.g. `2.1.304`).
- **How to detect**: a test makes a pane with `exec -a claude /bin/sleep` and compares tmux's name for it.
- **What to do**: handled. On macOS the backend reads argv[0] of the pane's foreground process group leader, as tmux on Linux does.
- **Status**: Handled

### `macos.stty.device-flag`

- **Platform**: macOS 26.7 (BSD `stty`), Linux (GNU coreutils 9.4 `stty`); first seen 2026-11-05
- **What you see**: when sudo or ssh asks for a password in a terminal session, the composer doesn't turn to dots.
- **Why**: to read another tty's settings, BSD `stty` takes `-f <device>` and GNU takes `-F <device>` (GNU has no such `-f`, and BSD's `-F` means something else). Their `stty -a` output differs too (BSD in a few lines like `lflags:`, GNU as one long list), but `echo`/`-echo` and `icanon`/`-icanon` are written the same.
- **How to detect**: `api/test/terminal/secret.test.ts` uses real `stty -a` output of both (`api/test/fixtures/tty-modes/`) and checks each platform's flag.
- **What to do**: handled. The platform interface `hostPlatform().terminals.read(tty)` (`sttySettings` in `api/src/host-platform/shared.ts`: `-f` on macOS, `-F` on Linux, `LC_ALL=C`); the rule reads only those two flags, the same in both formats (`api/src/terminal/secret.ts`).
- **Status**: Handled

### `macos.bash32.multibyte-var`

- **Platform**: macOS's `/bin/bash` (3.2); first seen 2026-10-20
- **What you see**: a message from the installer is missing a part, or under `set -u` it stops saying a variable is unbound.
- **Why**: bash 3.2 takes a multibyte character (e.g. a full-width parenthesis) right after `$VAR` as part of the variable's name.
- **How to detect**: run the script with macOS's `/bin/bash`.
- **What to do**: handled. A variable next to non-ASCII text is always written `${VAR}`.
- **Status**: Handled

### `macos.metrics.no-temperature`

- **Platform**: macOS 26.7 (Apple Silicon); first seen 2026-10-27
- **What you see**: on a Mac, Host status shows no degrees, only "Normal", "Warm", "Hot, slowed down" or "Overheating", with a note that macOS doesn't give temperatures to ordinary programs. A Linux host shows degrees.
- **Why**: macOS's temperature sensors are readable by root only (`powermetrics`, the SMC). The product can't ask for root; what any user can read is the thermal pressure the system posts (`notifyutil -g com.apple.system.thermalpressurelevel`, 0–4: `OSThermalNotification.h`'s nominal/moderate/heavy/trapping/sleeping; on Apple Silicon `pmset -g therm` only says nothing was recorded).
- **How to detect**: `@maderaojen/host-metrics` returns `{ kind: 'pressure', level }` on macOS; `unavailable` when it can't be read.
- **What to do**: handled. The interface shows the cooling state and says why (`hostStatus.thermal.pressureHint`); the ID is used in `web/src/features/host-status/`.
- **Status**: Handled

### `macos.metrics.freemem`

- **Platform**: macOS; first seen 2026-10-27
- **What you see**: (before it was avoided) memory counted from Node.js's `os.freemem()` makes a Mac look nearly full all the time.
- **Why**: macOS keeps free pages near zero on purpose; cache it can drop at once and purgeable pages aren't counted in `freemem`.
- **How to detect**: —
- **What to do**: handled. On macOS `@maderaojen/host-metrics` reads `vm_stat`: used = app memory (anonymous less purgeable pages) + wired + compressed, Activity Monitor's "Memory Used"; on Linux `/proc/meminfo`'s `MemAvailable`.
- **Status**: Handled

### `macos.no-sha256sum`

- **Platform**: macOS; first seen 2026-10-20
- **What you see**: the installer fails to verify the Node.js it downloaded.
- **Why**: macOS has no `sha256sum`.
- **How to detect**: —
- **What to do**: handled. On macOS the built-in `shasum -a 256` is used.
- **Status**: Handled

### `macos.nohup.no-console`

- **Platform**: macOS 26 (Darwin 25); fleet's runner account (`fleetrun1`, a system launchd service with no login session), seen on quasar 2026-11-20
- **What you see**: a pull request's checks on the Mac fail `scripts:release`: remote-run's tests (removed 2026-12-10) say "the run didn't start" and the deploy script's test says the screen catalog "didn't run on its own". The same tests pass under your own account.
- **Why**: both places started their background job with `nohup … &`; in such an account the job never started (its pid file was never written), and without `nohup` the same tests pass on the same host and account. macOS's `nohup` tries to detach from the console, which a background service doesn't have; the exact error wasn't captured (the tests' temporary folder is removed when they end).
- **How to detect**: `scripts/detach.test.mjs` fails on a `nohup` in `scripts/`.
- **What to do**: no `nohup`. The background job ignores hang-ups itself (`bash -c "trap '' HUP; …"`, which what it runs keeps); it also gets its own session (Linux's `setsid`, perl's `POSIX::setsid` on macOS). All of it goes through `scripts/lib/detach.sh` (used now by `scripts/dev/deploy.sh`).
- **Status**: Handled (2026-11-20; remote-run removed 2026-12-10, and `scripts/lib/remote-run-peer.sh` with it)

### `macos.keychain.claude-login-expiry`

- **Platform**: macOS 26, Claude Code 2.1.310; found on a maintainer's Mac 2026-10-26. The left-over credentials file confirmed and handled 2026-11-19 with macOS 26.7, Claude Code 2.1.325
- **What you see**: an extra (Janus) account, e.g. `claude-mad`, has no "login expires in N days" reminder in the quota list or the account details, and stays "ready". The native default account, just logged in again, shows "Log in to use this account" on the AI accounts page (its usage still loads).
- **Why**: Hestia reads only `claudeAiOauth.refreshTokenExpiresAt` from `.credentials.json` in the account's config dir (ADR 0028). On macOS Claude Code keeps credentials in the Keychain: a Janus account's config dir (`~/.config/madera/janus/profiles/<name>`) has no such file; the Keychain item is named `Claude Code-credentials-<first 8 hex digits of the SHA-256 of the config dir's path>` (e.g. `fd97d327` for `…/profiles/claude-mad`, checked with `shasum -a 256`; only the item names were looked at, never their contents), and `Claude Code-credentials` for the native default. The native account's `~/.claude/.credentials.json` is a left-over copy: after logging in again on 2026-11-19 the Keychain item's modification time (`mdat`) was that day, while the file was still from 11-17, with an expiry of 11-17 inside, so it read as "expired". The Keychain also still has `7f04a8cb`, for `~/.config/acp/profiles/claude-mad` from before the rename.
- **How to detect**: the `mdat` printed by `security find-generic-password -s <item name>` (no `-w`: attributes only, never the contents, no prompt) is later than the credentials file's modification time, so the file is stale. Account status then (and for a Janus account, which has no file) has `login.state` `unknown`.
- **What to do**: the backend compares the two modification times through the platform seam `host-platform` `keychain.itemModifiedAt` (`account-status/login-expiry.ts`): when the Keychain is newer the expiry is unknown and the account no longer asks to log in; when the file is newer (the CLI wrote back to it) it is read as before. `unknown` shows no expiry text, and the CLI itself still warns in the conversation within 3 days. Knowing the real expiry would mean reading the Keychain's contents (the tokens), which would widen ADR 0028's exception to "never read tokens" and may bring up a Keychain access prompt (the same kind of problem as `macos.tcc.prompt-blocks`); it waits for the user's decision.
- **Status**: Partly handled (the native account's left-over credentials file, 2026-11-19; the expiry on macOS is still unknown)

### `macos.tailscale.cli-not-on-path`

- **Platform**: macOS 26.7, Tailscale 1.9x (the app); first seen 2026-10-24
- **What you see**: (preventive) the desktop app's "Approve with a signed-in device" lists no hosts on the tailnet.
- **Why**: an app opened from Finder or the Dock doesn't read the shell's settings; its `PATH` has only the system folders, and `tailscale` isn't in them. The Tailscale app keeps its CLI inside the app (`/Applications/Tailscale.app/Contents/MacOS/Tailscale`, which run from a terminal is the CLI; run from an app, see `macos.tailscale.cli-needs-term`); `/usr/local/bin/tailscale` is only a forwarding script the app can optionally install, and Homebrew's is `/opt/homebrew/bin/tailscale`.
- **How to detect**: the desktop app checks these three fixed paths in order (`CLI_PATHS` in `desktop/macos/src/tailnet/core.rs`) and answers `tailnet_unavailable` when none is there.
- **What to do**: handled. Without the CLI the screen says "Couldn't read the Tailscale device list. Enter the address"; when Tailscale isn't running (`BackendState` other than `Running`) the list is empty and the screen says "No hosts found on Tailscale. Enter the address".
- **Status**: Handled

### `macos.tailscale.cli-sandbox-writes`

- **Platform**: macOS, Tailscale 1.104.2 (App Store build); first seen 2026-10-27 (tested on comet)
- **What you see**: (prevention) the connect-push receiver gets this Mac's HTTPS certificate with `tailscale cert`. The command succeeds (`Wrote public cert to c.pem`) but the file isn't in the current folder; the CLI first prints `Warning: the macOS CLI runs in a sandbox; this binary's filesystem writes go to $HOME/Library/Containers/io.tailscale.ipn.macos/Data`.
- **Why**: the App Store build of Tailscale is a sandboxed app and its CLI runs in the same sandbox, so files at relative paths land in its own container. If Hestia read that container, macOS would ask "Hestia would like to access data from other apps".
- **How to detect**: that warning line, or a file missing from where it was expected.
- **What to do**: handled (avoided by design). The desktop app runs `tailscale cert --cert-file - --key-file - <name>` and reads the PEM from stdout: no file written, no other app's container read (`desktop/macos/src/receiver/mod.rs`); the certificate is kept in memory only, Tailscale keeps and renews its own copy. The name comes from `CertDomains` in `tailscale status --json`; without one (HTTPS off on the tailnet) the way isn't shown and the screen says why. `-` has not been tried on the App Store build yet (to verify on a Mac); the first certificate took 37 s, so it is asked for in the background before the add-host screen needs it, which shows "Preparing" meanwhile.
- **Status**: handled (`--cert-file -` on the App Store build to verify on a Mac)

### `macos.tailscale.cli-needs-term`

- **Platform**: macOS 26.7, Tailscale 1.104.1 (app build); first seen 2026-10-27 (tested on quasar)
- **What you see**: the desktop app's "Approve with a signed-in device" always says "No hosts found on Tailscale", even with Hestia running on the same tailnet; the connect-push receiver likewise says this Mac has no Tailscale.
- **Why**: the Tailscale app's binary (`/Applications/Tailscale.app/Contents/MacOS/Tailscale`; `/usr/local/bin/tailscale` just calls it) is both the app and the CLI, and tells them apart by the `TERM` environment variable: run from a terminal it has `TERM` and acts as the CLI; run by an app opened from the Dock or Finder it has none, tries to start its window, and exits with `The Tailscale GUI failed to start … (Tailscale.CLIError error 3)` and no output.
- **How to detect**: `env -i HOME=$HOME /Applications/Tailscale.app/Contents/MacOS/Tailscale status --json` prints that error; with `TAILSCALE_BE_CLI=1` added it prints the status.
- **What to do**: handled. The desktop app always runs the Tailscale CLI with `TAILSCALE_BE_CLI=1` (`run` in `desktop/macos/src/tailnet/mod.rs`, shared by the host list and the receiver); the Homebrew build ignores it. When the list really can't be read, the screen says "Couldn't read the Tailscale device list. Enter the address", apart from "No hosts found". The backend service and the installer are unaffected: the first doesn't run the Tailscale CLI, the second runs in a terminal.
- **Status**: handled

### `macos.open-socket-errno`

- **Platform**: macOS 26.7.1, Node.js 24.22.1; first seen 2026-11-05 (tested on quasar)
- **What you see**: opening a Unix socket in the viewer (a `.sock` some program keeps in a folder) says a general error instead of "this isn't a regular file".
- **Why**: `open()` on a Unix socket fails with `EOPNOTSUPP` (errno 102) on macOS and `ENXIO` on Linux. Node has no name for macOS's 102: the error's `code` is empty and its message `Unknown system error -102`, so code that only looks at `code` doesn't recognise it.
- **How to detect**: the "a Unix socket" case of `api/test/extensions/host-files/host-files.test.ts` runs on a real socket.
- **What to do**: handled. The host's file reads (`api/src/extensions/host-files/reader.ts`) also compare `errno` with `os.constants.errno`'s `EOPNOTSUPP`, `ENXIO` and `ENOTSUP`, and answer 400 `path_not_a_file`. Listings are unaffected: they go by the `Dirent`'s type and never list a socket.
- **Status**: handled

### `macos.window.controls-over-page`

- **Platform**: the macOS desktop app (Tauri 2.12's `TitleBarStyle::Overlay`, macOS 26); first seen 2026-11-13 (reported by the owner)
- **What you see**: in the window's top row, where the traffic lights are, text like an error message sometimes shows partly under them (the banner for a host that can't be reached, or an SSH connection reconnecting).
- **Why**: the Mac app draws the page under a see-through title bar, and the system draws the traffic lights over the page (13pt in, centred in the top 40pt: `TRAFFIC_LIGHTS` in `desktop/macos/src/main.rs`). The page didn't know that corner was taken: the sidebar's brand row kept 72px clear on its own, but a connection banner sat at the window's top starting 16px in, its icon and text under the lights. The brand row's room was in `rem`, narrower than the lights at a smaller text size; and the sign-in pages (adding a host), in the phone's layout, have their back button in that corner.
- **How to detect**: the tap scenario `scripts/fixtures/tap-targets/scenarios/windowControls.mjs`, with a fake Mac host, finds no text and nothing to press in the lights' rectangle on Home, with the sidebar folded, in a chat, at the smallest text size and on the add-a-host page, each with the host unreachable too (nothing in the lights' rectangle, nothing moved down); `web/src/host/macWindow.spec.ts` holds `TRAFFIC_LIGHTS` and the page's room for them together.
- **What to do**: handled. The room the lights take is written in one place: `--window-controls-inline-size` and `--window-controls-block-size` in `web/src/design-system/tokens/global.css` (72px and 40px in the Mac window, in px so text size doesn't shrink them; 0 elsewhere), with `<html data-window-controls="mac">` set by `web/src/host/macWindow.ts`. Since 2026-11-19 (ADR 0091) there is no connection banner at the top: a host that can't be reached and SSH reconnecting are said by the status bar's first item (the whole bar tinted), and on the sign-in pages by a floating capsule kept below the top safe area (the lights' band), so nothing is in the lights' row and the window still drags by its title bar; the sidebar's brand row, the folded rail and the top row's height use the same values; a page outside the desktop layout (the sign-in pages) takes the block size as its top safe area and moves down.
- **Status**: handled

### `macos.path.no-sbin`

- **Platform**: macOS (`lsof` is in `/usr/sbin`); met 2026-12-08 on a self-hosted CI runner, whose PATH was `…:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`
- **What the person sees**: Usually nothing. When the backend starts with a short PATH, it can't see what a program holds open: a Codex conversation opened outside the terminal isn't recognized and a dev server's folder isn't shown. This time two macOS tests failed in a pull request's checks (`unavailable`).
- **Cause**: `lsof` is in `/usr/sbin`, `ps` in `/bin`. When the starting program (a CI runner, a service with a partial PATH) has no `/usr/sbin` on its PATH, `execFile('lsof')` isn't found and the platform layer, as designed, takes it as "can't see".
- **How to detect**: `api/test/host-platform.test.ts` "macOS, live" inspects a process's open files with a PATH of only `/usr/bin:/bin`.
- **How it's handled**: The platform layer's one way of running programs, `runCommand` (`api/src/host-platform/shared.ts`), appends `/usr/bin`, `/bin`, `/usr/sbin`, `/sbin` to the PATH (those already there stay where they are; the PATH's own order wins).
- **Status**: Handled (2026-12-08)

### `macos.webkit.display-asleep-no-mouse`

- **Platform**: macOS 26.7.1, Playwright 1.65.2 (WebKit 2370); measured 2026-12-10 on quasar
- **What the person sees**: On a Mac, the browser tests (`web:test-browser`'s macOS (WebKit)) and the tap tests fail wherever they use the mouse (a resting mouse's card, a menu's second level, pressing a status bar cell…), only when nobody is at the computer (at night, display off); with someone using it they pass.
- **Cause**: With the display asleep, headless WebKit gets no mouse move from Playwright (only clicks on a top-level page), and in Vitest's test frame not even clicks. With the display on (`caffeinate -d -u`) it gets them all. A locked screen that is still lit was not measured.
- **How to detect**: On a Mac, after `pmset displaysleepnow`, open a page in Playwright's WebKit and `page.mouse.move`: the page gets no `pointermove`; the same under `caffeinate -d -u` does.
- **How it's handled**: What runs the browser tests and the tap tests keeps the display awake on a Mac and lets go when done: `keepDisplayAwake()` in `scripts/lib/display-awake.mjs` starts a `caffeinate -d -u -w <pid>` tied to the process; Vitest's browser tests call it from `web/scripts/browserTestsSetup.mjs` (global setup), the tap tests before opening a browser (`browserFor` in `scripts/fixtures/tap-targets/lib.mjs`).
- **Status**: Handled (2026-12-10)

## All platforms

### `all.tailscale.port-taken`

- **Platform**: all; first seen 2026-10-20
- **What you see**: after installing, another service you had (another site, say) is gone, or Hestia's address opens something else.
- **Why**: the tailnet HTTPS port (443 by default) already proxies to another service.
- **How to detect**: the installer reads `tailscale serve status` before building or replacing anything.
- **What to do**: handled. When the port is taken the installer stops before changing anything and asks you to pick another with `--tailscale-https-port` (e.g. 8443).
- **Status**: Handled

### `all.tailscale.serve-cli-json`

- **Platform**: all (hosts with Tailscale); tested with Tailscale 1.104.1 (macOS 26, the app's CLI at `/usr/local/bin/tailscale`), 2026-11-11
- **What you see**: after a Tailscale update, a dev server's "Share to tailnet" may fail ("Tailscale didn't share it"), or a shared address may drop from the list.
- **Why**: dev servers (`docs/specs/dev-servers.md` §6.1) read `tailscale status --json` (`BackendState`, `CertDomains`) and `tailscale serve status --json` (`TCP`, `Web["<name>:<port>"].Handlers["/"].Proxy`), and run `tailscale serve --bg --yes --https=<port> <target>` and `tailscale serve --yes --https=<port> off`. Those JSON fields and command forms are the CLI's output; Tailscale doesn't promise them as a stable interface.
- **How to detect**: `api/test/host-platform-tailscale.test.ts` (`tailscale status --json`) and `api/test/extensions/dev-servers/tailscale-serve.test.ts` (`serve status`) parse real captured output (`api/test/fixtures/tailscale/1.104.1/`, host and tailnet names replaced); after an update, capture a new sample into a new folder and run it again. At run time, output it can't read isn't guessed at: an unreadable status offers no sharing ("Tailscale isn't running"), and a `serve` whose own mapping can't be read back counts as failed and isn't recorded.
- **What to do**: handled. `tailscale status --json` is read and parsed only in `api/src/host-platform/tailscale.ts` (an SSH link's addresses and host software's version use it too), and every `serve` call and parse is in one place, `api/src/extensions/dev-servers/tailscale-serve.ts`; only mappings Hestia recorded itself are managed (removed only when both port and target still match), never Hestia's own serve entries (e.g. 8443, 8748) or the user's. Tested on quasar 2026-11-11: shared a throwaway `python3 -m http.server`, opened it at its tailnet address (200), stopped sharing, and `tailscale serve status --json` was byte-for-byte what it was before.
- **Status**: Handled

### `web.chromium.local-network-access`

- **Platform**: the web app in Chrome and other Chromium browsers (seen in Chrome 155 on macOS); first seen 2026-10-22
- **What you see**: after opening a new frontend address (moving a development frontend to another subdomain, say), adding the host or logging in keeps failing as if the backend were down, while the same backend works from the old address.
- **Why**: the backend is only on Tailscale (a `100.x` address), which Chromium treats as the local network. A public site may only reach local addresses once you allow "local network access", and that permission is kept **per site**: the old address was allowed, the new one has to be allowed again. Until then the request is blocked before it is sent; the console says `Permission was denied for this request to access the 'local' address space` and the page only gets `Failed to fetch`, which looks the same as a stopped backend or a CORS mismatch.
- **How to detect**: the failed request itself doesn't say why. When a login fails to connect (a `TypeError`), the login page looks at two more things: whether the browser is Chromium (`navigator.userAgentData.brands` includes `Chromium`), and what `navigator.permissions.query({ name: 'local-network-access' })` answers; anything but `granted`, or a browser that doesn't know the permission's name, counts as possibly this (`web/src/shell/connect/loginError.ts`). From the host the backend is fine (`curl` to localhost and to the ts.net address answer 200, and the CORS preflight is right).
- **What to do**: allow local network access for that address and reload: click the icon left of the address bar → Site settings → Local network access → Allow (or Chrome Settings → Privacy and security → Site settings → Additional permissions → Local network access). The apps are not affected. The connection error on the login and add-host forms says to do this (interface text `login.error.chromiumLocalNetworkAccess`); once the permission is granted, the usual connection error is shown.
- **Status**: Hinted

### `linux.stat.f-is-filesystem`

- **Platform**: Linux (GNU coreutils' `stat`); first seen on Ubuntu 2026-10-25
- **What you see**: building Android with a release key on a Linux host (`scripts/publish-android.sh`, `scripts/install-app.sh --android`) stops at "要是 600：chmod 600 …" even though the password file is 600.
- **Why**: the permissions were read with macOS's `stat -f %Lp` first, falling back to Linux's `stat -c %a` only on failure. BSD's `-f` means "use this format"; GNU's `-f` means "show the file system the file is on", which succeeds too and prints the file system's details, so the fallback never ran. The Android keys used to live only on a Mac, so nobody noticed.
- **How to detect**: the key tests in `scripts/install-app.test.mjs`, run on Linux.
- **What to do**: handled. Try GNU's `stat -c %a` first (BSD doesn't know `-c` and fails), then BSD's `stat -f %Lp` (`scripts/android-signing.sh`). New scripts use the same order.
- **Status**: Handled


### `linux.umask.group-writable`

- **Platform**: Linux hosts whose umask is `0002` (Debian/Ubuntu's user-private-group default); pulsar, 2026-11-05 (non-interactive ssh and heavy-run's jobs both have `0002`)
- **What you see**: in a full run on pulsar, `api/test/ssh-access/authorizedKeys.test.ts` (5 tests) and `api/test/cli/sshAuthorize.test.ts` (3, "no link printed") fail with `file_mode: …/.ssh/authorized_keys`. On quasar (umask `022`) they pass.
- **Why**: the tests make `authorized_keys` with `writeFileSync`, so its mode comes from the umask: 664 (group-writable) with `0002`. The code refuses a group-writable file as sshd's StrictModes does, which is right; when it writes the file itself it sets the mode explicitly (`writeAtomically` in `src/ssh-access/authorizedKeys.ts`), so only the tests' fixtures are affected, not what Hestia does.
- **How to detect**: run those two test files on a host with umask `0002`; with `umask 022` all of them pass (tried on pulsar, 2026-11-05).
- **What to do**: the tests make `authorized_keys` (and `~/.ssh`) with an explicit mode (`writeFileSync(file, …, { mode: 0o600 })`, then `chmodSync`, in each file's `writeKeyFile`), so the host's umask doesn't matter; the code's check is unchanged. A new test runs under umask `0002`: what the code makes itself is 0700/0600, and a group-writable file the umask left is still refused. New tests that make this file use `writeKeyFile`.
- **Status**: Handled (tests fixed 2026-11-05; pass on quasar with umask `022` and `0002`, and on pulsar with `0002`)

### `linux.net.dual-stack-bind`

- **Platform**: Linux (`net.ipv6.bindv6only = 0`, the default); pulsar, 2026-11-05
- **What you see**: `api/test/setup-loopback.test.ts`'s "another program holding the port on 127.0.0.1 doesn't answer for it" times out, with an unhandled `listen EADDRINUSE: address already in use :::<port>`. It passes on quasar.
- **Why**: the test has one program listen on `127.0.0.1:<port>`, then the app `listen(port)` (on `::`) on the same port, assuming the system lets both bind (macOS does). On Linux `::` takes IPv4 as well by default, and the `127.0.0.1` port is taken, so it fails. The test reproduces what happened on macOS on 2026-10-27 (a Codex CLI held the port on `127.0.0.1`), which can't happen this way on Linux.
- **How to detect**: run that test file on Linux.
- **What to do**: the test's app listens on IPv6 alone (`listen({ port, host: '::', ipv6Only: true })`), which sets up "another program holds `127.0.0.1`" on both hosts without skipping; a failed `listen` fails the test instead of escaping unhandled. What it tests, `test/setup-loopback.ts`, is fine on Linux: supertest lets the system pick a port (port 0), and a dual-stack `::` never gets one already held on `127.0.0.1`.
- **Status**: Handled (test fixed 2026-11-05; passes on quasar and pulsar, not skipped)

### `linux.jvm.localized-socket-errors`

- **Platform**: a JVM on a Linux host (OpenJDK 21.0.13.1, `LANG=zh_TW.UTF-8`); pulsar 2026-11-22
- **What you see**: the full run's `native:android-ssh-places` fails: `PlaceRaceTest#nothingAtEveryPlaceIsThatKindOfFailure` expects `connect_refused` and gets `connect_timeout`. quasar passes.
- **Why**: the JVM's connect error messages come from the system's `strerror`, translated to the host's language (「連線被拒絕 (connect failed)」); `Connector.classify` tells a refusal by `refused` in the message. Android's messages are always English, so the app is not affected; only the JVM tests run on a host are.
- **How to detect**: run `scripts/ssh-tunnel-jvm-tests.sh PlaceRaceTest#nothingAtEveryPlaceIsThatKindOfFailure` on a Linux host set to a language other than English.
- **What to do**: `scripts/ssh-tunnel-jvm-tests.sh` runs the JVM with `LC_ALL=C`, so the messages are English as on Android.
- **Status**: Handled (2026-11-22, passes on pulsar)

### `all.tmux.missing-or-old`

- **Platform**: Linux, macOS; hosts without root, and hosts whose system tmux is older than 3.0 (RHEL 8, say); 2026-11-15
- **What the user sees**: the installer used to stop when it found no tmux, telling people to `sudo apt install tmux`; without root they couldn't go on. A system tmux too old (2.7, say) wasn't stopped, but `tmux new-session -e` (3.0 on) failed.
- **Why**: tmux itself ships source only, and the system's package manager needs root.
- **How to detect it**: the installer reads `tmux -V` and compares it with `TMUX_PIN_MINIMUM` (3.0) in `api/scripts/install/tmux.pin`.
- **What to do**: handled. When the system's is missing or too old, the installer has a pinned, SHA-256-checked micromamba install a pinned tmux from conda-forge into `~/.local/share/hestia/tmux/`, writes it into `.env` as `HESTIA_TMUX_DIR`, and the service and the `hestia` command both put it first on `PATH` (`ensure_user_tmux` in `api/scripts/install/user-tools.sh`). Only when conda-forge has nothing for this CPU or can't be reached does it stop, saying what to do without root (build from source into `~/.local/bin`).
- **Status**: Handled (2026-11-15; the flow is tested with a fake micromamba, the download not yet run on a real host without sudo; see `docs/plans/install-no-root.md`)

### `linux.systemd.linger-needs-admin`

- **Platform**: Linux (systemd); systems whose polkit rules make `loginctl enable-linger` take an administrator
- **What the user sees**: asked whether to keep running after logout, saying yes ends in "needs administrator rights"; left off, closing SSH leaves the phone unable to connect.
- **Why**: a user service runs under the user's systemd, which stops when the last login ends; linger keeps it running, but whether users may turn it on for themselves is up to the system's polkit rules.
- **How to detect it**: the installer tries `loginctl --no-ask-password enable-linger`, then reads `loginctl show-user --property=Linger`.
- **What to do**: hinted. It prints the `sudo loginctl enable-linger $USER` for an administrator, and the way without root: `--no-service`, running in the foreground inside tmux (which keeps running after logout where systemd-logind has the default `KillUserProcesses=no`), and your own crontab's `@reboot` at boot ("A host without root" in the install guide). The installer is meant to set that up itself later.
- **Status**: Hinted

### `linux.tmux.login-records`

- **Platform**: Ubuntu 24.04, tmux 3.4 (linked with libutempter); first seen 2026-11-22. macOS's tmux (Homebrew 3.8) isn't linked with it and writes nothing
- **What the user sees**: `last` and `who` full of `tmux(<pid>).%N`, burying the real logins from outside; `uptime` counts them as users too. pulsar collected 14,341 in three weeks: about 1,500 from the usage probe, most of the rest from the tmux servers the unit tests, tap tests and pull request checks open.
- **Why**: for every pane it opens, tmux writes a utmp/wtmp record through a setgid-utmp helper (`/usr/lib/x86_64-linux-gnu/utempter/utempter`).
- **How to detect it**: `last | grep -c 'tmux('`; whether a tmux server writes them: `NoNewPrivs` in `/proc/<server pid>/status` (0 writes).
- **What to do**: handled. A process with no_new_privs can't gain the helper's group, so tmux writes nothing and the panes work as before. Only where nobody types:
  - **Usage probe**: opens no tmux since 2026-12-24 (ADR 0136), so it leaves no records.
  - **Tests and CI**: on Linux, `scripts/check-all.sh` and the taps' `run.sh` try `setpriv` once and, if it works, re-run themselves under it; fleet's CI jobs (dev-platform `fleet/lib/worker.sh`) run under it on Linux too.
  - **The cost**: nothing under it can use sudo, ping, crontab or other programs that gain privileges, and it passes on to everything started from there, including background programs that stay running. So the main tmux server, where your own sessions run, is left alone. Codex started there must get `--no-daemon` (every Codex Hestia starts does): without it Codex starts a background program that carries the restriction, every later Codex on that account connects to it, and sudo fails inside (it happened during a manual test on 2026-11-22; cleaned up).
  - **Checked** (2026-11-22, pulsar; the usage probe runs only Claude, the rest is what tests and CI meet): Claude Code 2.1.325's `/status`, `/usage`, `/doctor` and self-update; Antigravity CLI 1.5.8's `/usage` and `/config`; Codex 0.171.0's start-up, sign-in flow, `/status`, `/usage`, `/mcp`, `codex doctor` and its own Linux sandbox (which sets no_new_privs itself anyway). Codex's background program, which runs the commands (`codex app-server`), works under it too: rate limits (`account/rateLimits/read`) and running a command (`command/exec`) as before, `git` over SSH fine, only sudo refused (checked through its own protocol, no AI involved, against a run without it). Tap tests run as before: WebKit (Playwright webkit-2370, `iOS (WebKit)` and `iOS, two hosts (WebKit)`) passed; Playwright's bundled Chromium starts without its sandbox by default, so it isn't affected.
  - A host without `setpriv`, or where it can't be used, runs as before.
- **Status**: Handled

## iOS app

### `ios.webkit.no-snapshot-gesture-off`

- **Platform**: the iOS app's `WKWebView` (WebKit behaviour; iOS Safari is not affected); first seen 2026-10-21
- **What you see**: in the app, after opening Settings from Home, swiping right from the left edge uncovers a plain white page instead of Home; Home only comes back once you let go. The page's own back button is fine.
- **Why**: the edge swipe slides a *snapshot* of the page before. WebKit takes it at the moment history moves on from that page, and only while `allowsBackForwardNavigationGestures` is on. The app used to turn the gesture off on Home (there is nothing to go back to from there), so leaving Home took no snapshot and swiping back to it could only draw white. Safari keeps the gesture on, so it has one.
- **How to detect**: the code can't tell (nothing signals whether a snapshot was taken); only on a device.
- **What to do**: handled, in the web code only (no native change). Home no longer turns the gesture off; it blocks it at its origin as iOS Safari does: a touch starting within 24 px of the left edge is `preventDefault()`ed on touchstart, except on a control such as a button (`web/src/shell/navigation/nativeBackGesture.ts`). Chat still turns it off where the web's own edge swipe runs (its back button reaches into the edge, and blocking a touch there would eat the tap), but turns it on for the moment Chat is left (the navigation's `beforeEach`) and back to what the next page wants once the navigation ends, so WebKit can take Chat's snapshot. To be confirmed on a device.
- **Status**: Handled

### `ios.webkit.safe-area-under-keyboard`

- **Platform**: the iOS app's `WKWebView` (the `WKWebView` stays full screen, the keyboard over it); reported by the user on an iPhone (2026-11-07)
- **What the user sees**: with the keyboard up the composer sits about 46pt above it (it should be 12pt); after a first fix, the composer jumped as the keyboard closed.
- **Why**: with the keyboard up `env(safe-area-inset-bottom)` is still 34pt (the home indicator's band), though the keyboard covers it; the native side sends `max(0, inset − covered)` every frame, but since 2026-11-06 (`60144fed`) the page no longer used it, so the composer kept room for the covered home indicator. The first fix wrote that value back as a custom property on `<html>`, which restyles the whole page every frame of the keyboard's last 34pt: the animation stalled, which looked like a jump.
- **How to detect**: the app can't tell; `web/src/interactions/nativeViewport.spec.ts` checks each frame's height and that nothing is written on `<html>`; the real distance needs a look on the phone.
- **How to handle**: handled. The safe-area tokens keep the device's value; the page's surface reaches as far under the keyboard as the band it covers (`nativeViewport.ts`), so what keeps clear of the safe area rests on the keyboard, with one `<body>` height written per frame.
- **Status**: handled

### `ios.webkit.stale-overflow-scroller`

- **Platform**: the iOS app's `WKWebView`; reproduced on the iOS 27.0 simulator (2026-10-31), reported by the user on an iPhone; iOS Safari not checked
- **What you see**: right after opening "New session" (the path picker, its field focused and the keyboard coming up), the list won't move under a finger; a short drag counts as a tap, the keyboard goes away and the sheet drops back to its height, and only then does the list drag.
- **Why**: the sheet changes size for the keyboard while it is still sliding in, and WebKit keeps the native scroller it built before. A drag is then not taken over by the browser (no `pointercancel`, no scroll), and a short one is handled as a tap that takes the focus from the field. With the keyboard up just the same, the list drags when there is no slide-in or when the keyboard comes up after the sheet has settled; rebuilding the list's scroller once (overflow held for a frame) also brings it back at once.
- **How to detect**: the code can't tell; the native UI test `testNewSessionPickerScrollsRightAfterOpening` (`web/ios/App/NativeUITests/`, `scripts/test-native-ui.mjs --ios`) reproduces and checks it on a simulator.
- **What to do**: handled (a workaround). ui-vue 0.90.0's `BottomSheet` rebuilds what scrolls in it once it has slid in (`overlays/refreshScrollers.ts`: overflow held for a rendered frame, then given back, the scroll position kept). Remove it once WebKit is fixed: when the test above still passes without it.
- **Status**: Handled

### `ios.webkit.focus-while-sheet-opens`

- **Platform**: the iOS app's `WKWebView`; reproduced on the iOS 27.1 simulator (2026-12-05), reported by the user on an iPhone
- **What you see**: in a new session, the folder menu opened the first time (its field focused for typing, the keyboard rising with it) won't let the project list be dragged; after tapping elsewhere so the keyboard goes, then the field again to bring it back, it drags.
- **Why**: the field is focused in the frames the menu is put up in, the keyboard rises then, and from then on WebKit doesn't take over drags on the menu's list (no `pointercancel`, no scroll). Unlike `ios.webkit.stale-overflow-scroller`, it happens with the slide-in turned off too, and rebuilding the scroller once the keyboard is at rest (overflow paused, the menu or the list 1px smaller) doesn't help; only focus given after the menu has come to rest (a tap on the field, or focus by code some 0.3–0.8 s later) does.
- **How to detect**: not from the code; the native UI test `testFolderSwitcherScrollsOnFirstOpen` reproduced it on the simulator until 2026-12-19, when it went with the folder switcher (`docs/plans/project-roots.md` step 7). The folder picker no longer focuses anything as it opens on the phone; `testNewSessionPickerScrollsRightAfterOpening` checks the list drags right after opening, and `testPickerSearchModeScrollsItsLastRowAboveTheKeyboard` checks the search mode.
- **What to do**: handled (workaround). A phone sheet doesn't focus its field as it opens: `SheetOrDialog` focuses it once the sheet has come to rest (`web/src/components/overlays/sheetFocus.ts`, `durationMs.slow`, one timer under a second, which WebKit still counts as the tap that opened it, so the keyboard comes), leaving any other field of the sheet the person has already gone to. The folder picker's own focus after it has read the folder waits as long on the phone (`usePathField`'s `firstFocusAfterMs`). Remove once WebKit is fixed: focus as it opens again, and if the test above still passes, the workaround can go.
- **Status**: Handled

### `ios.webkit.held-touch-hover`

- **Platform**: the iOS app's `WKWebView`; reproduced on the iOS 27.0 simulator (2026-10-31), reported by the user on an iPhone
- **What you see**: press on a list for a moment and then slide, and the row under the finger keeps a pressed background while the list scrolls.
- **Why**: WebKit treats the element under a held finger as both `:hover` and `:active`, and keeps them once the list scrolls; when a short drag counts as a tap, the mouse events it sends next leave `:hover` on that row too. The path picker's rows had a `.dir-picker__row:hover` not limited to a mouse, so they lit up (the tap guard's own `data-pressed` was already off by then).
- **How to detect**: the native UI test `testScrollingThePickerListPressesNoRow` reads each row's background and `:hover`/`:active` while the list scrolls.
- **What to do**: handled. Pressed and hover looks follow one rule (interactions-vue 0.17.0's README and `pressStyleViolations`): pressed only by `[data-pressed]`, `:active` only as the fallback without the guard, `:hover` only inside `@media (hover: hover) and (pointer: fine)`. `web/src/interactions/pressStyles.spec.ts` and ui-vue's `test/pressedContract.test.ts` fail on any violation, with no exceptions list.
- **Status**: Handled

### `ios.webkit.caret-under-fixed-sheet`

- **Platform**: iOS `WKWebView` in the app; reported on the user's iPhone, reproduced on the iOS 27.1 simulator (2026-12-25); iOS Safari not checked
- **What you see**: in a sheet that slides up from the bottom (such as "Rename host"), a tapped text field gets its focus ring and the keyboard opens, but there is no caret, and none after typing either. The chat's text box is fine.
- **Why**: the sheet is `position: fixed`, inside a box that was `position: fixed` too and only passed its height on. WebKit drew the caret on that outer layer, under the sheet's own background. Turning styles off one at a time on the simulator: the caret appears once the outer box isn't positioned, or once the field or the sheet's body is a layer of its own (`will-change: transform`); changing `overflow`, `isolation`, `pointer-events` or `user-select`, or removing the scrim, does nothing.
- **How to detect**: the native UI test `testRenamingAHostShowsTheCaret` (`web/ios/App/NativeUITests/`, `scripts/test-native-ui.mjs --ios`) takes a run of pictures after tapping the field and after typing, and looks for the caret's color inside the field.
- **What to do**: `BottomSheet` in `@maderaojen/ui-vue` 0.153.1 makes the outer box `display: contents`, which covers every bottom sheet; the package's `BottomSheet.browser.spec.ts` checks that no box around the sheet makes a layer. In an overlay of your own with a text field, don't wrap a `position: fixed` element that has a background in another `position: fixed` one.
- **Status**: Handled (2026-12-25), waiting for the user to confirm on an iPhone

### `ios.webkit.stale-caret-in-card`

- **Platform**: iOS `WKWebView` in the app; reported on the user's iPhone, reproduced on the iOS 27.1 simulator (2026-11-06); iOS Safari not checked
- **What you see**: after a long paste becomes a card, the caret is drawn to the left of the card, not in the text box below it. Typing puts the text in the box, and the caret moves there with it.
- **Why**: the cards used to sit inside the composer card, above the text box. When one appeared the card grew upward: the box stayed put on screen but moved down inside the card, and WebKit kept drawing the caret where the box used to be inside the card (off by exactly how far the box moved in it). None of these helped: setting the same selection again, blur and focus, changing the text and back, a zero-width character held over frames, the native plugin's `inputDelegate.textWillChange`/`textDidChange`, holding the box's overflow for a frame to rebuild its scroller. Only real typing updates it.
- **How to detect**: the native UI test `testPastedCardLeavesTheTextBoxWhereItWasInTheCard` (`web/ios/App/NativeUITests/`, `scripts/test-native-ui.mjs --ios`) measures where the box is inside the card before and after a paste becomes a card.
- **What to do**: avoided. The cards now ride just above the card (`web/src/components/chat/ChatComposer.vue`, teleported above it like the arrow keys), so the box never moves inside the card, and clearing the cards on send no longer strands the caret. While the editor is expanded to full screen the cards are back inside (the card covers what is above it), so it can still happen there. Once WebKit fixes it they can move back inside: check the caret on the simulator after moving them, then change the test to check the caret.
- **Status**: Handled (2026-11-06)

### `ios.keyboard.bar-paste-stuck-ime`

- **Platform**: iOS `WKWebView` (the Hestia Dev app, Capacitor 8) and Safari; reproduced on an iPhone 15 with iOS 18.7 (2026-11-05); chatgpt.com in Safari does the same, native apps don't
- **What you see**: after pasting with the paste button in the bar above the keyboard (not the long-press menu), typing Zhuyin brings up no candidates and inserts a bare symbol such as "ㄨ"; the next key pastes the same text again. Closing and reopening the keyboard brings it back.
- **Why**: what is stuck is the keyboard's input session with WebKit's content view (`WKContentView`), not the way WebKit inserts the text: nothing the page can do helps (blur and focus in the same task, `setSelectionRange`, toggling `readOnly` or `inputmode`, taking the paste over and inserting the text itself). A device test (2026-11-06, the internal IME test page) showed that calling `inputDelegate.textWillChange(view)` and then `textDidChange(view)` on the `WKContentView` that has the keyboard makes the keyboard read the text again, and composing comes back; `reloadInputViews` and `unmarkText` don't help.
- **How to detect**: right after a paste (`insertFromPaste`), or when a Zhuyin key arrives as `insertText` without composition (told by `isZhuyinKey` in `web/src/lib/util/ime.ts`).
- **What to do**: worked around in the iOS app (Hestia and Hestia Dev): after every paste into a field, or a Zhuyin key that arrives without composition (at most once per 100ms), `web/src/native/imeKeyboardRefresh.ts` asks the native plugin (`notifyTextChanged` in `web/ios/App/App/ImeResetPlugin.swift`) to tell the keyboard the text changed; the keyboard stays open and nothing is pasted again. A failed call is recorded as problem code `ime.refresh-failed`. The first build had no effect at all: the Capacitor proxy that `registerPlugin` returns treats even `then` as a native method, so returning it from an async function leaves the `await` waiting forever; wrapping it in a plain object (`plainPlugin`) made it work, with a regression test in `imeKeyboardRefresh.spec.ts`. Safari and the web version can't be fixed: the stuck state is inside the keyboard, out of the page's reach; closing and reopening the keyboard is the only way. Remove when iOS no longer leaves the keyboard stuck after a bar paste (confirm by re-testing on the internal IME test page): take out `imeKeyboardRefresh.ts` and the plugin (both files' headers say how).
- **Status**: Partly handled (2026-11-06): worked around in the iOS app, confirmed on the user's device (Hestia Dev build 3060); Safari and the web version as before

### `ios.webkit.no-select-while-typing`

- **Platform**: iOS `WKWebView` (the Hestia and Hestia Dev apps) and Safari; iPhone 15, iOS 18.7 (2026-11-06); chatgpt.com in Safari does the same; native apps such as Claude don't
- **What you see**: while the input field has focus and the keyboard is up, long-pressing text in the chat doesn't start a selection, it only scrolls. Tapping outside the field first closes the keyboard, and then a long press selects.
- **Why**: while a field has focus, WebKit doesn't start a selection on a long press over text outside it; native apps close the keyboard themselves and then start selecting. All a page can do is close the keyboard on the long press, but the same press doesn't carry on into a selection, so it still takes a second press.
- **How to detect**: the code can't tell; only visible on a device.
- **What to do**: not handled (decided 2026-11-06). Closing the keyboard on a long press was tried and taken out: the same press doesn't carry on into a selection, and tapping outside the field already closes the keyboard, so it added nothing. What users do: tap outside the field to close the keyboard, then long-press to select.
- **Status**: Recorded

### `ios.webkit.file-menu-at-last-touch`

- **Platform**: iOS `WKWebView` (the Hestia and Hestia Dev apps); reported on the user's iPhone (2026-11-06), reproduced on the iOS 27.1 simulator; Safari uses the same WebKit upload panel and likely does the same, not checked
- **What you see**: with the text box focused and the keyboard up, tapping upload brings up the system menu (Photo Library / Take Photo / Choose File); the keyboard then goes down and the text box drops to the bottom, but the menu stays where it was, far from the upload button.
- **Why**: WebKit's upload panel (`WKFileUploadPanel`) shows the menu for `<input type="file">` at the web view's last touch, not at the input. Measured on the simulator: the input sits at the bottom (y 802) while the menu stays at 454–496. Opening it later (calling `click()` once the keyboard is down) doesn't help: the last touch is still that point in mid-air.
- **How to detect**: the native UI test `testUploadMenuStaysBesideTheButtonAndOpensThePhotoPicker` (`web/ios/App/NativeUITests/`, `scripts/test-native-ui.mjs --ios`) taps upload with the keyboard up, checks the menu sits beside the upload button, and opens and cancels the photo picker.
- **What to do**: the iOS app no longer uses the system menu: the upload button opens Hestia's own menu (Photo Library, Take Photo, Choose File), and the choice opens the photo library, camera or Files through a native plugin (`web/ios/App/App/FilePickerPlugin.swift`, page side `web/src/native/filePicker.ts`), which copies the chosen files into the app's temporary folder for the page to read. Without the plugin (web, Android, an older app) it is `<input type="file">` as before. Safari and the web version can't change it: WebKit places the menu. Remove when WebKit shows the menu beside the input: take out the plugin (its header says how).
- **Status**: Partly handled (2026-11-06): the iOS app uses its own menu; the menu position and picking confirmed on the user's device (Hestia Dev build 3092); Safari and the web version as before

### `ios.webkit.long-press-selects-nearby`

- **Platform**: iOS `WKWebView` (the Hestia / Hestia Dev apps) and Safari; reported by the user on an iPhone (2026-11-09). Android's WebView sends `contextmenu` on a long press and starts selecting too; handled the same way.
- **What you see**: long-pressing something with its own menu (a ticket, a session, a board's entry, the send button), the screen flashes as the menu comes up (the user: "it makes the screen flash"). In the app a long press could also open a link preview.
- **Why**: two things together, both about 0.5 s after the press. (1) When the pressed element can't be selected, iOS selects the nearest text it finds instead; the old approach (cancel `selectstart`, clear on `selectionchange`) can only clear a selection once it is there, so a selection (and the magnifier) could be painted for a frame and then vanish. (2) Hestia's own sequence (recorded frame by frame in Playwright WebKit/Chromium, 2026-11-09): the pressed grey (`--color-bg-subtle`) at 100ms, at 480ms the lift switched at once to the lighter panel surface with a shadow, and then the bottom sheet's scrim darkened the whole page, the lifted row included, within 180ms: light, then dark, a flash. The scrim is at `<body>` level and the row inside the panel's stacking context, so the row can't be raised above it.
- **How to detect**: `web/src/interactions/longPressSurfaces.spec.ts`: every component using `useLongPress` or `@contextmenu` must mark it `data-long-press`. (1) shows only with a real long press on a device or the simulator; Playwright's touches don't make WebKit start a selection.
- **What to do**: elements with their own long press carry `data-long-press`, and the only rule for it is in `web/src/design-system/tokens/global.css` (not selectable, no callout, no image drag, fields inside unchanged). For the length of the press the whole page can't be selected either: interactions-vue 0.18.0's press guard puts `data-press-active` on `<html>` from the press until 300ms after release, with its own rule; the old clearing stays as the fallback. On a ticket only the title line is the long-press surface; what it opens can be selected and copied. Lifted, the row keeps the pressed grey, and the shadow and scale fade in with the scrim instead of brightening first. The iOS app turns off link previews (`ios.allowsLinkPreview: false` in `capacitor.config.ts`; links already go through Hestia's own confirmation). Android's WebView has no link preview to turn off. Since 2026-11-13 nothing in the app is selectable and no system callout comes up by default; what may be copied (chat text, the terminal, fields, code, keys, the handoff summary, files, a ticket's detail...) is marked so, with the rule likewise only in `global.css` (`web/src/interactions/textSelection.spec.ts` stops a component setting `user-select` itself).
- **Status**: Partly handled (2026-11-09): the rule, the guard and our own flash are changed, and Playwright confirms the lift no longer jumps colour; a real long press on an iPhone (or the simulator) to confirm no nearby text is selected and nothing flashes is still to do. The link preview change needs the app rebuilt.

### `ios.webkit.layer-dropped-after-slide`

- **Platform**: iOS `WKWebView` (the Hestia / Hestia Dev app) and Safari; reported by the user on an iPhone (2026-11-12).
- **What you see**: opening or closing the sidebar, the magnifier on Home's round search button vanishes and comes back just as the page arrives. The new-session button beside it, glass too, doesn't.
- **Why**: the page pushed aside (`.app-main`) slides by `transform`; WebKit gives it a compositing layer of its own for the animation and drops it once the animation ends, laying out again what on the page already has its own layer (the glass's `backdrop-filter`). The search button's magnifier is not inside the glass element but a sibling over it (ui-vue `ExpandingSearch`'s `__toggle` over its `__surface`), and in that frame the glass is drawn before the icon over it; the new-session button's icon is inside its glass element, drawn in the same layer, so it doesn't flash. Inferred from WebKit's compositing rules: Playwright WebKit's video and screenshots don't catch that frame, not yet confirmed frame by frame on a phone.
- **How to detect**: the tap scenario "sidebar under the page" (`scripts/fixtures/tap-targets/scenarios/sidebarLayers.mjs`) checks that `.app-main` declares `will-change: transform` closed and open. The flash itself shows only on a real device.
- **What to do**: `.app-main` always declares `will-change: transform` (`web/src/phone/PhoneAppShell.vue`), keeping its own layer at rest, so arriving no longer drops it. Side effect: it is always the box `position: fixed` inside is placed in, as while open; it is the same box as the screen's (`body` is pinned to it), so nothing moves. Remove when WebKit no longer lays out the content over glass again at an animation's end.
- **Status**: Handled (2026-11-12); to confirm on an iPhone that it no longer flashes

### `ios.webkit.keyboard-frame-oversized-inset`

- **Platform**: the iOS Hestia / Hestia Dev app (`WKWebView`, `Keyboard.resize: None`, the keyboard's height sent to the page every frame by `HestiaBridgeViewController.swift`); reported by the user on an iPhone (2026-11-14, several times a day).
- **What you see**: the whole app seems taller, its bottom gone: the composer and the sidebar's bottom are off the screen; rotating or opening and closing the keyboard doesn't help, only restarting the app.
- **Why**: the page sets `body`'s height to the height the native side sends plus the part of the home indicator's band (the bottom safe area) the keyboard covers. That band was kept as the largest ever seen, growing only; the native side's way of working it out (`webView.safeAreaInsets.bottom − (web view height − keyboard top)`) gives far more than 34pt at a moment iOS reshapes the web view (inferred: the app switcher's snapshots, a system sheet over the app), and once kept every frame added it, `body` staying taller than the screen (reproduced in a unit test: after one 493 it is 1311px on an 852 screen). Which system action sends it is not yet confirmed on a device.
- **How to detect**: `web/src/interactions/nativeViewport.spec.ts`'s "one oversized frame…"; the internal build's 對話頁回到前景 records (`web/src/internal/chat-probe/`) note and announce a page taller than the screen, watch list W20.
- **What to do**: `web/src/interactions/nativeViewport.ts`: the band is what the last keyboard-down frame said, never past the device's own bottom safe area (`env(safe-area-inset-bottom)`); `body` is never taller than the window. Web only, the installed app needs no rebuild.
- **Status**: Handled (2026-11-14); to see it stay away on an iPhone for a while

### `ios.keychain.default-access-group`

- **Platform**: the iOS app (Hestia, Hestia Dev), when the Notification Service Extension was added (2026-11-10); from Apple's Keychain documentation, not yet seen on a device
- **What you see**: unhandled, nothing visible, but the host list and its logins and the SSH passwords and keys the app stores would go into the Keychain group shared with the extension, where the extension could read them.
- **Why**: when the app's entitlements list `keychain-access-groups`, a Keychain item that names no group goes into the first group listed. Hestia's host list (`@aparajita/capacitor-secure-storage`) and the SSH plugin name none. Also, `$(AppIdentifierPrefix)` has a value only while signing, so Info.plist can't use it; the group's name starts with the Team ID instead (this account's App ID prefix is its Team ID).
- **How to detect**: in `web/ios/App/App/App.entitlements`, the first entry of `keychain-access-groups` must be the app's own `$(AppIdentifierPrefix)$(PRODUCT_BUNDLE_IDENTIFIER)`.
- **What to do**: the app's entitlements list its own group first, then the shared `<Team ID>.<bundle id>.push-notices`; the notice keys (`NotificationService/PushNoticeStore.swift`) name the shared group explicitly. The extension's entitlements list only the shared group.
- **Status**: Handled

### `ios.app.background-suspends-forwards`

- **Platform**: the iOS app (Hestia Dev, the phone's 轉發到這台 / forward to this device, 2026-11-11); the Android app lasts longer in the background, but the system may stop it too. From Apple's app life cycle documentation and the SSH tunnel's existing behaviour; the forwards themselves not yet seen on a device
- **What you see**: forward a dev server to the phone, switch to Safari or another app and open `http://127.0.0.1:<port>/`: it works at first, then stops opening after a while; it comes back only when you return to Hestia.
- **Why**: iOS suspends an app soon after it goes to the background (there is no "keep a network connection in the background" an ordinary app can use), and the SSH connection and the port listening on the phone stop with it; Hestia's SSH tunnel already pauses in the background and reconnects in the foreground (the background handling in `TunnelManager.swift`).
- **How to detect**: the dev server's page says the forward has stopped, or the list `getForwards` returns lacks it.
- **What to do**: on the phones the forwarded address isn't handed to a browser; it opens inside the app (`web/src/features/dev-servers/DevServerView.vue`, spec `docs/specs/dev-servers.md` §6.3), so Hestia stays in front and the forward keeps going. While the tunnel pauses in the background its forwards stop listening, and they open again on the same local port in the foreground; when one can't, the page says so and offers to forward again. A line under the page says the forward works only while Hestia is open.
- **Status**: Handled (code and unit tests, 2026-11-11); going to the background and back on a real phone not yet checked.

### `ios.webkit.glass-icon-during-slide`

- **Platform**: iOS WebKit (Safari, and the Hestia app's WKWebView); seen 2026-11-13 frame by frame in a recording of the iOS 27.1 Simulator's Safari; the desktop WebKit (Playwright) doesn't show it
- **What the person sees**: opening or closing the phone's sidebar, the magnifier on Home's search button at the bottom is gone for the whole slide, only a blurred glass circle left; it comes back about 80 ms after the slide stops, so it looks as if it vanished and reappeared.
- **Why**: the sidebar slides the whole of Home (`.app-main`) with a `transform`, which iOS runs on GPU layers. The button's frosted glass is drawn by a separate element underneath (ui-vue `ExpandingSearch`'s `__surface`, with a `backdrop-filter`), and the magnifier is a later sibling without a layer of its own; while the animation runs the glass's layer is drawn over it, and it is back once the page is composited again. In the DOM the icon is there all along, opacity 1; with the glass off it stays.
- **How to detect**: nothing the code can tell; it has to be seen: open the tap fixture in the iOS Simulator (Safari, `http://127.0.0.1:<port>/?platform=ios`), record opening and closing the sidebar with `xcrun simctl io booted recordVideo`, and look at the button frame by frame.
- **What we do**: from ui-vue 0.118.0, `ExpandingSearch` with `glass` puts the round button and what is `beside` it on compositing layers of their own (`will-change: transform`), drawn over the glass; checked frame by frame in the Simulator before and after. A browser test in libs checks the style. Anything else stacked as a sibling over a glass layer, under an ancestor that slides with a `transform`, gets a layer of its own the same way.
- **Status**: handled (2026-11-13); to be confirmed on a device

### `ios.capgo.reload-encodes-address`

- **Platform**: iOS app (Hestia Dev, the live update plugin `@capgo/capacitor-updater` 8.54.2 with `keepUrlPathAfterReload: true`); `URLComponents` checked with this Mac's Foundation (2026-12-05), matching what was seen on a device
- **What the person sees**: after entering or leaving a preview, or a live update, the new-session page's folder reads `%252FUsers%252F…`; a session opened from that page is stored with that folder, and its notifications are titled with it.
- **Why**: reloading the web files, the plugin rebuilds the address with `urlComponents.query = currentURL.query`. `URL.query` is still percent-encoded, but the `URLComponents.query` setter takes it as plain text and encodes `%` again as `%25`: one more level on every reload, the fragment too. 9.0.2 does the same.
- **How to detect**: `%25` in the address's query; a create event in the backend's `session-events.jsonl` whose `cwd` doesn't start with `/`.
- **What we do**: the plugin is patched with patch-package (`web/patches/@capgo+capacitor-updater+*.patch`, applied by `postinstall` on `npm ci`) to put them back as they are, with `percentEncodedQuery` and `percentEncodedFragment`. The patch changes only iOS code, so it counts only in the iOS native fingerprint and a merge rebuilds only the iOS Hestia Dev. The web decodes a new session's folder encoded too many times back (`readDraft` in `web/src/lib/launch/draft.ts`), and the backend makes a session only in an absolute path (`api/src/routes/sessions.ts`). When the plugin is updated and the patch no longer applies, `npm ci` fails: drop the patch if upstream fixed it, else redo it for the new version.
- **Status**: handled (2026-12-05); Hestia Dev to be reinstalled, to be confirmed on a device

## Android app

### `android.fcm.notification-skips-app`

- **Platform**: Firebase Cloud Messaging in the Android app; from FCM's documentation, while building the background fetch (2026-11-10)
- **What you see**: unhandled, a reminder arriving with the app in the background shows only the general text; the app gets no chance to fetch the notice from the host first.
- **Why**: an FCM message with a `notification` (including `android.notification`) is shown by the system while the app is in the background, without calling the app's `onMessageReceived`; only a data message wakes the app's messaging service. Also, only one service may take `com.google.firebase.MESSAGING_EVENT`, and `@capacitor-firebase/messaging` brings its own.
- **How to detect**: the code can't; look at what the relay sends (`push-relay/src/fcm.ts`) and at the merged manifest.
- **What to do**: for a reminder marked `appFetches`, the relay sends Android data only (older apps never get one: only an app with the background code subscribes with `appFetches`; to an older host that doesn't know notice keys, the app still subscribes with `reminders: 2`, which the relay takes as the same). The app's manifest removes the plugin's service (`tools:node="remove"`) for `HestiaMessagingService`, which hands every other message to the plugin as before. After the user force-stops the app, data messages don't arrive (Android's rule) until the app is opened again.
- **Status**: Handled

### `android.fcm.plugin-service-internals`

- **Platform**: `@capacitor-firebase/messaging` 8.5.2 in the Android app (pinned to that version in package.json); checked against its source on 2026-11-10
- **What you see**: unhandled, after a plugin upgrade: a new push token the host never hears of, something the plugin newly handles (deleted messages, say) the app ignores, or a tap on a notification the app drew not opening its screen.
- **Why**: to fetch the notice first, the app replaces the plugin's service (see `android.fcm.notification-skips-app`), so it relies on the plugin's undocumented internals: the service's class name, that service only forwarding `onNewToken`/`onMessageReceived`, those two `public static` methods on `FirebaseMessagingPlugin`, and the plugin taking an intent with `google.message_id` as a notification tap (`handleOnNewIntent`). Any of these can change quietly in a new version.
- **How to detect**: `web/scripts/check-firebase-messaging.mjs` reads the installed plugin and lists whatever moved; check-all's `web:firebase-plugin` runs it when the package files, the manifest or `HestiaMessagingService.java` change.
- **What to do**: the plugin's version is pinned (no `^`), so an upgrade meets this check; change `HestiaMessagingService` for each item it lists, confirm on a device that a new token, a reminder and a tap all work, then move the version here.
- **Status**: Handled

### `android.recents.pre13-snapshot`

- **Platform**: the app on Android 8–12 (API 26–32); recorded while building the app lock (2026-10-22), not yet seen on a device with those versions
- **What you see**: with the app lock on, switching apps on Android 12 or earlier may still show the app's content in the recents thumbnail instead of the cover. Android 13 and later don't.
- **Why**: `Activity.setRecentsScreenshotEnabled(false)`, which hides only the recents picture, exists from Android 13 (API 33). Older versions only have `FLAG_SECURE`, and keeping it on would stop the user taking screenshots inside the app too, so the app sets it in `onPause` and clears it in `onResume`; some devices take the thumbnail before `onPause`.
- **How to detect**: the code can't tell (nothing signals when the thumbnail is taken); only on a device.
- **What to do**: best effort (`handleOnPause` in `web/native-plugins/app-lock/android/…/AppLockPlugin.java`); there is nothing better to do, and Android 13 and later are not affected.
- **Status**: Recorded

### `android.webview.no-image-menu`

- **Platform**: the Android app's WebView (Hestia, Hestia Dev); from how Android's WebView behaves (no system menu on a held image, no Web Share), recorded 2026-11-13, the handling not yet seen on a device
- **What you see**: holding a picture in the full-screen preview brings up nothing; on an iPhone and in Chrome it offers "Save image". The sidebar's Download isn't shown in the Android app either.
- **Why**: unlike Chrome, Android's WebView has no menu for a held image unless the app adds one; `navigator.share` doesn't exist and a `blob:` download is dropped. CSS `-webkit-touch-callout` is WebKit's alone.
- **How to detect**: `heldImageMenu()` in `web/src/platform/saveFile.ts` (`'page'` in the Android app) and `saveWay()` (`null` with neither Web Share nor the app's share plugin).
- **What to do**: the app has a `FileShare` plugin (`web/android/app/src/main/java/com/maderaotech/hestia/FileSharePlugin.java`) that writes the file to the app's cache and opens the system share sheet through the FileProvider; the page reaches it through `web/src/native/fileShare.ts` as `saveFile()`. In the Android app the image preview handles a still hold itself (`web/src/composables/chat/useHeldImageSave.ts`) and saves through the same `saveFile()`. The rule is in `docs/specs/text-selection.md`.
- **Status**: Handled (2026-11-13); needs the Android app rebuilt; the share sheet and saving to Photos not yet confirmed on a device

### `android.webview.frame-navigation-unseen`

- **Platform**: the Android app's WebView (Hestia, Hestia Dev); from Chromium's rule (a frame's http(s) navigation doesn't reach `shouldOverrideUrlLoading`) and Android's `WebResourceRequest` (which doesn't say which frame sent it), recorded 2026-11-17, not yet confirmed on a device
- **What you see**: nothing, normally. When a file-preview page has project files read into it, its scripts can put them in an address and take the page (or a frame inside it) there; the iOS and Mac apps stop it, the Android app couldn't.
- **Cause**: the WebView hands only the main page's http(s) navigations to `shouldOverrideUrlLoading`, not a frame's; other schemes (`mailto:`, `intent:`) it does hand over, and Capacitor's `launchIntent` would open them in another app. `shouldInterceptRequest` sees every request but not which frame sent it; `isForMainFrame()` is true only for the main page's own document, so the app's own calls to its hosts are false too.
- **How to detect**: `native.frame-navigation-refused` in Logcat (`HestiaWebViewClient.java`).
- **How it's handled**: `HestiaWebViewClient` (in front of Capacitor's client) follows `FrameNavigation.java`: in `shouldOverrideUrlLoading`, a frame's navigation anywhere but the app's own is stopped and handed to no app; in `shouldInterceptRequest`, a request for a page (`Accept` with `text/html`, or `Upgrade-Insecure-Requests`) to neither the app's origin nor one the page is showing in a frame (a dev server's, which the page tells the app through `HestiaWebBridge.setFrameOrigins`, `web/src/platform/frames.ts`) is answered on the phone with an empty 403 and never sent. Pictures, scripts and the app's own API calls carry neither header and pass. Until it is confirmed on a device, a preview page with project files read into it holds its scripts back on Android as in a browser (`ANDROID_FRAME_GUARD_CONFIRMED` in `web/src/platform/frames.ts`, watch list W31).
- **Status**: partly handled (2026-11-17); the Android app must be rebuilt; to confirm on a device that a frame's navigation carries `Accept: text/html` (if not, this layer catches nothing; then look at `Sec-Fetch-Dest`) and that dev servers' pages still work

### `android.webview.safe-area-insets`

- **Platform**: the Android app (targetSdk 36: edge to edge is enforced from Android 15; Capacitor 8's SystemBars with `insetsHandling: 'css'`); the iOS app on an iPad is full screen too (`contentInset: 'never'`) and uses the same variables. Reported by the user with the desktop layout on an unfolded foldable (2026-10-24)
- **What you see**: the desktop layout's top row (the toolbar) and the buttons at the end of a docked panel's title bar (dock back, close) sit under the status bar and the camera cutout, and pressing them goes to the system. The phone layout doesn't have this.
- **Why**: the app runs edge to edge, so the page has to keep clear of the system bars itself. A newer Android WebView gives the values through `env(safe-area-inset-*)`; an older one's `env()` has no system bar values, and Capacitor's SystemBars writes the same-named `--safe-area-inset-*` inline on `<html>` instead (outranking the design tokens' `env()` on `:root`). On iOS, WKWebView's `env()` gives all four sides (the bottom too since design-tokens 0.18.0; before that the token read the app's `--native-safe-area-bottom` first, set apart while the keyboard is up; the page reads it once for the band under the keyboard and clears it; an app built since 2026-11-15 no longer writes it and keeps the frame before the page runs in `window.__hestiaPendingKeyboardFrame` instead, while an older app's is still read). Code calling `env()` directly therefore gets 0 on an older WebView. The desktop layout didn't keep clear at all (only the phone layout's components used these variables).
- **How to detect**: the internal build's touch probe (account menu › touch probe) lists `safe area (used)` (what the page actually uses) and `safe area (inline on html)` (a value means SystemBars wrote it; `-` means the WebView's own `env()` is used) in its environment lines.
- **What to do**: always use the `--safe-area-inset-*` tokens, never `env()` directly (`web/src/design-system/tokens/tokens.spec.ts` enforces it). Desktop v2's shell keeps clear on all four sides with them (`DesktopV2AppShell.vue`), and the floating windows, the floating preview while dragging and the rail's preview stay inside. The tap tests simulate the status and navigation bars with the same inline variables (`scripts/fixtures/tap-targets/scenarios/desktopTouch.mjs`); the real values are still to be confirmed on the foldable and an iPad.
  Since 2026-10-26 the whole app does it one way: what is placed by script reads the tokens as numbers through interactions-vue's `createBrowserSafeAreaSource()` (a hidden element padded by the tokens, `data-safe-area-probe`, so the values SystemBars writes on `<html>` count too); ui-vue's surfaces placed against the screen (sheets, side panels, dialogs, floating menus) keep clear of the safe areas themselves; Hestia's floating things (the subagent panel, floating windows) keep to the "content frame" (`web/src/app-shell/contentFrame.ts`: the safe area less the header and the composer, measured from the elements). An iPhone held sideways keeps the phone layout clear of its sides too. The tap tests probe a simulated iPhone (upright and sideways), Android's phone app and the foldable's app: nothing pressable and no dialog title may be under the safe areas (`scripts/fixtures/tap-targets/safeArea.mjs`); fixed CSS rules have to use the safe-area tokens (`web/src/design-system/tokens/safeArea.spec.ts`).
- **Status**: Handled
