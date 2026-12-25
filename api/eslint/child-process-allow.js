// The files in api/src that may import node:child_process (Q-T1041).
//
// The API runs with `node --env-file=.env` (so does `hestia`, bin/hestia),
// so its environment holds the login secrets (src/programs/child-env.ts,
// SECRET_ENV_NAMES). A program started with no `env`, or with process.env,
// inherits them. So a file starts programs only once it is here, and every
// program it starts gets its env from childEnv(): written in the file
// (`env: 'childEnv'`), or handed in by its callers, `env` then naming where
// that env is made. test/eslint/child-process-allow.test.ts checks the
// first kind calls childEnv( and the second kind names a file that does.
// A new file: run every program through an existing one (git/run.ts,
// programs/run-program.ts runProgram; a module: ModuleHost
// platform.run) if you can; if not, add it here with why, after making
// sure each spawn in it gets childEnv().

/** @type {Record<string, { why: string; env: 'childEnv' | { from: string } }>} */
export const CHILD_PROCESS_ALLOW = {
  'src/account-readers/agy.ts': { why: "agy's usage probe", env: 'childEnv' },
  'src/account-readers/codex.ts': { why: "codex app-server for an account's limits", env: 'childEnv' },
  'src/account-status/login.ts': { why: "an account's CLI login and status (loginEnv)", env: 'childEnv' },
  'src/cli/delegate.ts': { why: "`hestia` asks tmux which session it is in", env: 'childEnv' },
  'src/cli/main.ts': { why: '`hestia open` attaches to the tmux session', env: 'childEnv' },
  'src/extensions/host-install/service.ts': { why: "the installer, detached, for the host's own update", env: { from: 'src/module-host/ports.ts' } },
  'src/extensions/provider-management/device-login.ts': { why: "codex's device login", env: { from: 'src/account-status/login.ts' } },
  'src/extensions/shell-commands/runner.ts': { why: "a chat's ! shell command", env: { from: 'src/services/messages.ts' } },
  'src/git/run.ts': { why: 'git: every git call goes through it', env: 'childEnv' },
  'src/host-platform/browser.ts': { why: "opening a page in this machine's browser", env: 'childEnv' },
  'src/host-platform/darwin.ts': { why: 'pbcopy (the rest goes through shared.ts runCommand)', env: 'childEnv' },
  'src/programs/run-program.ts': { why: 'runProgram: every program run once and read (tmux, ps, gh, fleet…)', env: 'childEnv' },
  'src/multiplexer/tmux/control.ts': { why: "a watched session's long-lived tmux control client (ADR 0111; one-off tmux commands go through runProgram)", env: 'childEnv' },
  'src/multiplexer/tmux/launch-line.ts': { why: 'stty on a pane\'s tty, before a long launch line (tmux itself runs through runProgram)', env: 'childEnv' },
  'src/permission-modes/codex-sandbox.ts': { why: "whether codex's sandbox works here", env: 'childEnv' },
  'src/processors/cli/spawn.ts': { why: 'an AI CLI run as a processor', env: { from: 'src/processors/cli/processor.ts' } },
  'src/usage-statusline/claude-statusline.ts': { why: "the person's own status line command", env: 'childEnv' },
};
