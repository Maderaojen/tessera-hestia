import { DEFAULT_PUSH_CONTENT } from '../contract/push.js';
// Every environment variable of Hestia's own (HESTIA_*, AUTH_*, and the
// few plain ones install.sh writes), in one list: who sets it, its default
// and what it is for. The code that reads a variable still reads it where
// it is used (config.ts, auth/index.ts, cli/main.ts…); this list is what
// test/env-schema.test.ts holds those readers, .env.example, install.sh and
// scripts/release.sh to, so a new variable can't be added in only one of
// them. Imports nothing.

/**
 * - install: scripts/install.sh writes it into .env.
 * - optional: the owner may set it in .env; blank or absent is the default.
 * - terminal: read by the hestia command from the shell it runs in, not .env.
 * - installer: given to install.sh itself (or used inside it), never in .env.
 * - child: set by the API for a process it starts (a pane, a probe).
 * - launcher: set for the API by the macOS launcher that starts it (Hestia.app), never in .env.
 * - legacy: an old name only ever removed (scripts/env-file.ts).
 */
export type EnvVarKind = 'install' | 'optional' | 'terminal' | 'installer' | 'child' | 'launcher' | 'legacy';

export type EnvVar = {
  name: string;
  kind: EnvVarKind;
  /** The value used when it is blank or absent (null: no value, or one worked out at run time). */
  default: string | number | null;
  summary: string;
};

// The defaults the code reads (config.ts, uploads/storage.ts) are these.
export const ENV_DEFAULTS = {
  PORT: 4791,
  AUTH_MAX_LOGIN_ATTEMPTS: 5,
  AUTH_LOGIN_LOCKOUT_MS: 15 * 60 * 1000,
  AUTH_GLOBAL_MAX_LOGIN_FAILURES: 10,
  HESTIA_UPLOAD_CONCURRENCY: 2,
  HESTIA_UPLOAD_TIMEOUT_MS: 120_000,
  HESTIA_UPLOAD_TOTAL_BYTES: 1024 * 1024 * 1024,
} as const;

export const ENV_VARS: readonly EnvVar[] = [
  // Written by install.sh.
  { name: 'AUTH_USERNAME', kind: 'install', default: null, summary: 'the login name' },
  { name: 'AUTH_PASSWORD_HASH', kind: 'install', default: null, summary: "the login password's scrypt hash" },
  { name: 'PORT', kind: 'install', default: ENV_DEFAULTS.PORT, summary: 'the port the API listens on' },
  { name: 'HOST', kind: 'install', default: '127.0.0.1', summary: 'the address the API listens on (loopback only)' },
  { name: 'CORS_ALLOWED_ORIGINS', kind: 'install', default: null, summary: 'frontend origins allowed to call the API; blank: the app WebViews' },
  { name: 'HESTIA_STATE_DIR', kind: 'install', default: null, summary: 'where the state is kept; blank: <madera home>/hestia' },
  { name: 'HESTIA_SESSION_PREFIX', kind: 'install', default: 'hestia-', summary: "every tmux session's name prefix" },
  { name: 'HESTIA_ENV_VERSION', kind: 'install', default: null, summary: 'which installer wrote this .env' },
  { name: 'HESTIA_NODE_BIN', kind: 'install', default: null, summary: 'the node the service and the hestia command run on' },
  { name: 'HESTIA_TMUX_DIR', kind: 'install', default: null, summary: "the folder of this user's own tmux, first on PATH; blank: the machine's tmux" },
  { name: 'HESTIA_COMMAND_NAME', kind: 'install', default: 'hestia', summary: "the hestia command's name for this install" },
  { name: 'HESTIA_SERVICE_NAME', kind: 'install', default: 'hestia-api', summary: "the service's name (--service-name), for the restart command" },
  { name: 'HESTIA_PUBLIC_URL', kind: 'install', default: null, summary: "the backend's address for pairing links (--tailscale)" },
  // Set by hand.
  { name: 'AUTH_MAX_LOGIN_ATTEMPTS', kind: 'optional', default: ENV_DEFAULTS.AUTH_MAX_LOGIN_ATTEMPTS, summary: 'failed logins from one source before it is locked out' },
  { name: 'AUTH_LOGIN_LOCKOUT_MS', kind: 'optional', default: ENV_DEFAULTS.AUTH_LOGIN_LOCKOUT_MS, summary: 'how long a lockout lasts' },
  { name: 'AUTH_GLOBAL_MAX_LOGIN_FAILURES', kind: 'optional', default: ENV_DEFAULTS.AUTH_GLOBAL_MAX_LOGIN_FAILURES, summary: 'failed logins from all sources before every login is refused' },
  { name: 'AUTH_LOCAL_USERS', kind: 'optional', default: null, summary: 'extra accounts usable only from this machine' },
  { name: 'HESTIA_PAIR_LINK', kind: 'optional', default: 'app', summary: 'which link hestia pair shows: app, web or both' },
  { name: 'HESTIA_APP_LINK_SCHEME', kind: 'optional', default: 'hestia', summary: "the app link's scheme (hestia-dev for Hestia Dev)" },
  { name: 'HESTIA_PUSH_CONTENT', kind: 'optional', default: DEFAULT_PUSH_CONTENT, summary: "what the app's notifications carry through the relay: reminder (only that something happened) or full (the text)" },
  { name: 'HESTIA_MULTIPLEXER', kind: 'optional', default: 'tmux', summary: 'which terminal multiplexer keeps the sessions: tmux (memory exists under the test runner only)' },
  { name: 'HESTIA_TMUX_CONTROL', kind: 'optional', default: 'off', summary: "on: a terminal view's screen follows tmux's control mode instead of being captured every beat (ADR 0111; tmux 3.2 or later, Hestia's own server); off: every beat" },
  { name: 'HESTIA_TMUX_SOCKET', kind: 'optional', default: null, summary: 'the tmux server (-L); blank: the session prefix without its dash' },
  { name: 'HESTIA_DIALOGUE_ROOT', kind: 'optional', default: null, summary: 'where archived turns are written; blank: <state dir>/dialogue' },
  { name: 'HESTIA_USER_BIN_DIR', kind: 'optional', default: null, summary: 'a per-user bin dir searched on top of PATH; blank: ~/.local/bin' },
  { name: 'HESTIA_WORKTREES_DIR', kind: 'optional', default: null, summary: "where a delegation's or branch line's worktree goes" },
  { name: 'HESTIA_PROVIDER_MANAGEMENT', kind: 'optional', default: '1', summary: 'set to 0 to leave out the account management extension (its routes and capability)' },
  { name: 'HESTIA_JANUS_BIN', kind: 'optional', default: null, summary: 'the janus command the Janus extension uses; blank: found on PATH' },
  { name: 'HESTIA_SIDELOAD_SITE', kind: 'optional', default: null, summary: "the install site's address, for a project's install pages among its suggested links; blank: none suggested" },
  { name: 'HESTIA_WEB_DIR', kind: 'optional', default: null, summary: 'the built web frontend served to the browser on this machine; blank: <api>/web, else <api>/../web/dist/client' },
  { name: 'HESTIA_EXTENSIONS_DISABLED', kind: 'optional', default: null, summary: 'built-in extensions to leave out, by id, comma-separated (e.g. janus)' },
  { name: 'HESTIA_UPLOAD_CONCURRENCY', kind: 'optional', default: ENV_DEFAULTS.HESTIA_UPLOAD_CONCURRENCY, summary: 'uploads received at once' },
  { name: 'HESTIA_UPLOAD_TOTAL_BYTES', kind: 'optional', default: ENV_DEFAULTS.HESTIA_UPLOAD_TOTAL_BYTES, summary: 'disk space all uploads may use' },
  { name: 'HESTIA_UPLOAD_TIMEOUT_MS', kind: 'optional', default: ENV_DEFAULTS.HESTIA_UPLOAD_TIMEOUT_MS, summary: 'how long one upload may take to arrive' },
  { name: 'HESTIA_PREVIEWS_DIR', kind: 'optional', default: null, summary: "where npm run preview:app puts a worktree's app previews; blank: <state dir>/previews" },
  { name: 'HESTIA_ROLLOUT_PROJECT', kind: 'optional', default: null, summary: "rollout's name for this backend's project; blank: the id in the platform.json beside the release it runs from" },
  { name: 'HESTIA_ROLLOUT_COMMAND', kind: 'optional', default: null, summary: 'the rollout command the backend reads what dev has up from (ADR 0132, api/src/deploys/rollout.ts); blank: rollout on PATH' },
  { name: 'HESTIA_DEPLOY_CHECKOUT', kind: 'optional', default: null, summary: "the project's main checkout, whose merges the deploy timeline lists (a release has no Git history); blank: none listed" },
  { name: 'HESTIA_SSH_FORWARD_PORT', kind: 'optional', default: null, summary: "the SSH listener's port (SSH ways forward to it); blank: 10000 above PORT" },
  { name: 'HESTIA_PR_CHECKS', kind: 'optional', default: null, summary: "off: a ticket's pull request checks are not read with gh (ADR 0088); blank: read them" },
  // The hestia command's terminal.
  { name: 'HESTIA_LOCALE', kind: 'terminal', default: null, summary: "the hestia command's language; blank: LC_ALL, LC_MESSAGES, LANG" },
  // install.sh's own.
  { name: 'HESTIA_HOME', kind: 'installer', default: null, summary: 'where install.sh puts the program' },
  { name: 'HESTIA_PASSWORD', kind: 'installer', default: null, summary: 'a password for a non-interactive install' },
  { name: 'HESTIA_INSTALL_PLATFORM', kind: 'installer', default: null, summary: 'the platform module to use (tests)' },
  { name: 'HESTIA_PLATFORM', kind: 'installer', default: null, summary: "install.sh's own: the platform it picked" },
  { name: 'HESTIA_I18N_DIR', kind: 'installer', default: null, summary: "install.sh's own: its message files" },
  { name: 'HESTIA_VERSION', kind: 'installer', default: null, summary: 'the release to install; absent: the channel\'s latest (an upgrade from the app never sets it)' },
  { name: 'HESTIA_UPGRADE_BASE', kind: 'installer', default: null, summary: 'where an upgrade from the app downloads the installer: a mirror, the tests' },
  { name: 'HESTIA_INTERNAL', kind: 'installer', default: null, summary: 'an internal web build; install.sh builds the pages without it' },
  { name: 'HESTIA_AWAY_SAID', kind: 'installer', default: null, summary: "install.sh's own: when the host can't be reached was already said, so the pairing after it doesn't say it again" },
  { name: 'HESTIA_LAUNCHER_IDENTITY', kind: 'installer', default: null, summary: 'macOS: the signing identity for the launcher app; absent: Developer ID, then Apple Development, then ad hoc' },
  { name: 'HESTIA_HOST_APP', kind: 'launcher', default: null, summary: "macOS: the launcher app's path (the privacy permissions' subject); read at start and taken out of the environment" },
  // Set for children.
  { name: 'HESTIA_DELEGATION_ID', kind: 'child', default: null, summary: "a delegate's tmux: its delegation" },
  { name: 'HESTIA_FORK_ID', kind: 'child', default: null, summary: "a branch line's tmux: its fork" },
  { name: 'HESTIA_COMMAND_FOUND', kind: 'child', default: null, summary: 'a command probe: the marker for found' },
  { name: 'HESTIA_COMMAND_MISSING', kind: 'child', default: null, summary: 'a command probe: the marker for missing' },
  { name: 'HESTIA_REMOVED_WORKTREE', kind: 'child', default: null, summary: "a repo's worktree.afterRemove (ADR 0098): the ticket worktree just removed" },
  { name: 'HESTIA_REMOVED_WORKTREES', kind: 'child', default: null, summary: "a repo's worktree.afterRemove (ADR 0098): every worktree this run is for, one a line" },
  // Gone.
  { name: 'AUTH_PASSWORD', kind: 'legacy', default: null, summary: 'the old plaintext password, removed when .env is written' },
];
