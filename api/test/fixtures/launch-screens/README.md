# Launch-screen captures

What a CLI's pane shows between its launch and its input box (ADR 0030,
ADR 0046): every screen in a driver's catalog (`launchScreens`), its input
box, and screens it must not be taken for. `test/runtimes-launch-screen.test.ts`
reads every file here with `readLaunchScreen` and the folder's runtime, and
checks that each catalog screen has a capture and that no two screens (or
another runtime's input box) read the same capture.

Path: `<runtime>/<expected>.<label>.txt`

- `runtime`: `claude`, `codex` or `agy`
- `expected`: a catalog screen's kind (`workspace_trust`, `update_prompt`,
  `cli_updated`, `resume_conflict`, `sign_in`, `first_run_setup`,
  `folder_choice`, `external_imports`), with `+<option>` for the option under the cursor of a
  menu (`+none` when it can't be placed); `input_ready` (its input box); or
  `unknown` (anything else: nothing is typed into it)
- `label`: CLI version and what the screen shows

Paths are shortened; user and host names replaced. When a CLI version
changes one of these screens, add its capture here
(`tmux -L <socket> capture-pane -p -t <target> > <file>`), change only that
runtime's catalog entry, and update `docs/reference/cli-version-alignment.md`.
A screen Hestia didn't recognise is kept under the state directory's
`launch-screens/unknown/` (ADR 0046 決策 7): a starting point for a new
capture once its paths and names are replaced.

| File | Source |
|---|---|
| `claude/workspace_trust+decline.2.1.281-usage-probe.txt` | Claude Code 2.1.281, usage-probe folder, real capture (2026-09-24) |
| `claude/workspace_trust+decline.2.1.283.txt` | Claude Code 2.1.283 (claude-work), fresh folder, real capture (2026-09-27; path shortened) |
| `claude/workspace_trust+decline.2.1.312.txt` | Claude Code 2.1.312, isolated tmux `-L hcapw`, fresh folder, real capture (2026-10-28; path shortened) |
| `claude/workspace_trust+decline.fresh-folder-2026-09-25.txt` | Claude Code, fresh folder, as shown 2026-09-25 |
| `claude/workspace_trust+trust.older-numbered-form.txt` | Older Claude Code wording, reconstructed |
| `claude/unknown.after-trust-sample.txt` | The fresh-folder prompt answered Yes, Claude's screen below it (sample) |
| `claude/unknown.after-decline-sample.txt` | The fresh-folder prompt answered No, the shell below it (sample) |
| `claude/input_ready.2.1.300-update-installed.txt` | A live Claude Code 2.1.300 pane's last lines, idle, after its background updater installed 2.1.301 |
| `claude/input_ready.2.1.295-update-installed.txt` | A live Claude Code 2.1.295 pane's last lines, the same |
| `claude/sign_in.2.1.281-usage-probe.txt` | Claude Code with no credentials, the usage probe's capture (2026-09-24) |
| `claude/first_run_setup.2.1.301-theme.txt` | Claude Code 2.1.301, isolated HOME and CLAUDE_CONFIG_DIR: the first-run theme picker |
| `claude/workspace_trust+decline.2.1.332.txt` | Claude Code 2.1.332, isolated tmux, fresh folder (2026-11-29; path shortened): the trust menu |
| `claude/workspace_trust+trust.2.1.332-cursor-moved.txt` | Same, after Down: the cursor on "Yes, I trust this folder" |
| `claude/unknown.2.1.332-after-decline.txt` | Same, answered No: the CLI's two new lines before it exits |
| `claude/input_ready.2.1.332-after-trust.txt` | Same, answered Yes: the input box (an `/effort` line above it) |
| `claude/input_ready.2.1.332-yolo-settings.txt` | Same, `--dangerously-skip-permissions --settings '{"skipDangerousModePermissionPrompt":true}'`: no warning |
| `claude/first_run_setup.2.1.332-theme.txt` | Same, isolated HOME and CLAUDE_CONFIG_DIR: the theme picker, Auto now the default |
| `claude/sign_in.2.1.332.txt` | Same, after the theme picker: the login methods, options 1 and 3 reworded |
| `claude/external_imports+disallow.2.1.314.txt` | Claude Code 2.1.314 through Janus, a project whose CLAUDE.md imports a shared one: kept by the app as an unknown screen (2026-10-30; paths and names replaced). Also `test/runtimes-unlisted-menu.test.ts`'s sample of a menu no catalog lists |
| `claude/external_imports+allow.2.1.314-cursor-moved.txt` | The same, cursor moved to Yes (edited from the capture above) |
| `codex/workspace_trust+trust.0.157.1.txt` | Codex CLI 0.157.1, isolated tmux, real capture (2026-09-27; path shortened) |
| `codex/input_ready.0.157.1-after-trust.txt` | Codex CLI 0.157.1 right after choosing Trust, real capture (2026-09-27; path shortened) |
| `codex/workspace_trust+trust.0.169.0.txt` | Codex CLI 0.169.0, isolated tmux `-L hx-codex-trust` and CODEX_HOME, a fresh git folder, real capture (2026-11-16; path shortened): the second option is now "Back to Agent Command Center" |
| `codex/workspace_trust+decline.0.169.0.txt` | Same, after one Down (a second Down stays: no wrap) |
| `codex/unknown.0.169.0-command-center.txt` | Same, after Enter on the second option (Esc and C-c do the same): the Agent Command Center, Codex still running; its C-c quits |
| `codex/input_ready.0.169.0-after-trust.txt` | Same, another fresh folder, right after Enter on Trust (paths shortened) |
| `codex/resume_conflict.0.160.0-janus-daemon.txt` | Codex CLI 0.160.0 via Janus, `--no-daemon` resume while the shared daemon still held the thread; isolated tmux, real capture (2026-10-05; path shortened) |
| `codex/resume_conflict.0.160.0-second-pane.txt` | Codex CLI 0.160.0, a second pane resuming a thread another pane had open; real capture (2026-10-05) |
| `codex/input_ready.0.160.0-after-resume.txt` | Codex CLI 0.160.0 right after a normal `resume`; real capture (2026-10-05; path shortened) |
| `codex/folder_choice.0.160.0.txt` | Codex CLI 0.160.0's working-directory menu, shown by a resume without `-C`; real capture (2026-10-05; paths shortened) |
| `codex/update_prompt+update.0.163.0.txt` | Codex 0.163.0, isolated tmux and CODEX_HOME whose `version.json` names a newer `latest_version`, as it starts (2026-10-16) |
| `codex/update_prompt+skip.0.163.0.txt` | Same, after one Down |
| `codex/update_prompt+skip_version.0.163.0.txt` | Same, after two Downs (a third wraps back to Update now) |
| `codex/input_ready.0.163.0-update-notice.txt` | Same, after Esc (skip): the input box under the "Update available!" notice |
| `codex/input_ready.0.163.0-update-check-off.txt` | Same CODEX_HOME launched with `-c check_for_update_on_startup=false`: no menu, no notice |
| `codex/sign_in.0.163.0.txt` | Same, after Skip with no credentials: the sign-in menu |
| `codex/sign_in.0.180.0.txt` | Codex CLI 0.180.0 with no credentials, isolated tmux, real capture (2026-12-25): asks "Choose how you want to use Codex.", the third option is "Sign in another way" |
| `codex/unknown.0.163.0-busy.txt` | Same with a dummy API key, a message being retried ("esc to interrupt" above the box) |
| `codex/cli_updated.0.163.0-cube-handoff.txt` | The cube handoff's pane after Codex picked Update now (live, 2026-10-16) |
| `agy/workspace_trust+trust.1.2.10.txt` | Agy 1.2.10, isolated tmux, 2026-09-25 |
| `agy/workspace_trust+trust.1.2.12-status-bar.txt` | Agy 1.2.12, 133-column app pane, real capture (2026-09-27) |
| `agy/unknown.input-box-sample.txt` | Agy's normal input box (sample, not the real box's rules) |
| `agy/unknown.after-trust-sample.txt` | The 1.2.10 prompt answered, Agy's input box below it (sample) |
| `agy/sign_in.1.5.3.txt` | Agy 1.5.3, isolated tmux and HOME (2026-11-13; e-mail and paths replaced), empty HOME: the sign-in menu, shown before trust |
| `agy/first_run_setup.1.5.3-theme.txt` | Agy 1.5.3, isolated tmux and HOME (2026-11-13; e-mail and paths replaced), token only: first-run page 1, the color scheme |
| `agy/first_run_setup.1.5.3-data-use.txt` | Page 2, "Terms of Service & Data Use", cursor on the checkbox |
| `agy/first_run_setup.1.5.3-data-use-done.txt` | The same, cursor on Done |
| `agy/workspace_trust+trust.1.5.3.txt` | Agy 1.5.3, isolated tmux and HOME (2026-11-13; e-mail and paths replaced): fresh folder |
| `agy/workspace_trust+decline.1.5.3-after-up.txt` | The same after one Up (the menu wraps) |
| `agy/workspace_trust+trust.1.5.3-resume-untrusted.txt` | `agy --conversation=<id>` in an untrusted folder |
| `agy/input_ready.1.5.3*.txt` | Agy 1.5.3, isolated tmux and HOME (2026-11-13; e-mail and paths replaced): at rest — fresh, `-accept-edits`, `-yolo`, `-after-reply`, `-after-interrupt`, `-ctrlc-once` ("press ctrl+c again to exit"), `-resumed`, `-pasted` (a 10 KB paste in the box) |
| `agy/unknown.1.5.3-busy-start.txt`, `-busy-streaming.txt` | Mid-reply: the box stays, "esc to cancel" in the footer |
| `agy/unknown.1.5.3-slash-completion.txt` | `/exit` typed: its completion list under the box |
| `agy/unknown.1.5.3-usage-panel.txt` | The TUI's `/usage` panel |
| `agy/unknown.1.5.3-after-exit.txt` | After `/exit`: the shell with Agy's resume hint |
| `agy/sign_in.1.3.3.txt` | Agy 1.3.3 (a copy of the binary), isolated HOME: the sign-in menu |
| `agy/first_run_setup.1.3.3-theme.txt` | Same, signed in (a copy of the token, deleted after): the first-run theme picker |
| `agy/workspace_trust+trust.1.3.3.txt` | Same, after first-run setup (data sharing left off): the workspace-trust menu |
| `agy/input_ready.1.3.3.txt` | Same, after trusting the folder: the input box under a dismissible notice (account name replaced) |
| `agy/workspace_trust+trust.1.5.20.txt` | Agy 1.5.20, isolated tmux, fresh folder (2026-11-29; path shortened): the trust menu, status bar now starting "auto ·" |
| `agy/workspace_trust+decline.1.5.20.txt` | Same, after Down: the cursor on "No, exit" |
| `agy/workspace_trust+trust.1.5.20-resume-untrusted.txt` | Same, `--conversation=<id>` in an untrusted folder: the trust menu first |
| `agy/input_ready.1.5.20-announcement.txt` | Same, after trusting: the input box under a new "Gemini 4 Carbon now available! · esc to dismiss" notice (account replaced); a first message typed here is sent |
| `agy/input_ready.1.5.20-next-announcement.txt` | Same, resumed, after Esc: the next queued notice |
| `agy/input_ready.1.5.20-resumed.txt` | Same, resumed in the trusted folder |
| `agy/input_ready.1.5.20-yolo.txt` | Same, `--dangerously-skip-permissions`, after trusting |
| `agy/sign_in.1.5.20.txt` | Same, empty HOME: the sign-in menu, before trust |
| `agy/unknown.1.5.20-busy-background-task.txt` | Agy 1.5.20 at work with a command in the background: the tasks panel between the box and the footer (a live session, 2026-11-29; its own text replaced) |
| `agy/unknown.1.5.20-busy-queued-message.txt` | Agy 1.5.20 at work with a message sent meanwhile waiting in its queue: the footer reads "Press up to edit queued messages" (a live session, 2026-12-01; its own text replaced) |
| `agy/input_ready.1.5.20-background-task-sample.txt` | The same at rest (sample: the footer set to "? for shortcuts", the step list removed) |
| `claude/workspace_trust+decline.2.1.335.txt` | Claude Code 2.1.335, isolated tmux `-L hestia-probe`, a fresh folder (2026-12-05; path shortened, user and host replaced): the trust menu, the same as 2.1.332 |
| `claude/input_ready.2.1.335-after-trust.txt` | Same, answered Yes: the input box |
| `codex/workspace_trust+trust.0.171.0.txt` | Codex CLI 0.171.0, isolated tmux, `--no-daemon -c check_for_update_on_startup=false`, a fresh git folder (2026-12-05; path shortened): the trust menu, the same as 0.169.0 |
| `codex/input_ready.0.171.0-after-trust.txt` | Same, after Enter on Trust: the input box |
| `codex/input_ready.0.171.0-plain-folder.txt` | Same flags, a fresh folder that isn't a git folder: straight to the input box, no trust menu |
| `agy/workspace_trust+trust.1.5.23.txt` | Agy 1.5.23, isolated tmux, a fresh folder (2026-12-05; path shortened): the trust menu, the same as 1.5.20 |
| `agy/input_ready.1.5.23-after-trust.txt` | Same, after Enter on trust: the input box (account replaced) |
