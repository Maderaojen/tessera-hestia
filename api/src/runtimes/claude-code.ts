import { randomUUID } from 'node:crypto';
import { probeClaude } from '../account-readers/claude.js';
import { claudeLoginProtocol } from '../account-readers/claude-login.js';
import { readClaudeLoginExpiry } from '../account-readers/login-expiry.js';
import { NATIVE_PROVIDER_HOMES, PROVIDER_ROOTS } from '../config.js';
import { CLAUDE_SESSION_ID, claudeAdapter } from '../providers/claude.js';
import { cancelledTextInBox, claudeClearInputKeys, readClaudeInputText } from '../providers/claude-input-box.js';
import { RUNTIME_LABELS } from '../contract/runtimes.js';
import { screenEnd, type LaunchScreenSpec } from './launch-screen.js';
import type { MenuSpec } from './startup-prompt-menu.js';
import { claudeModels } from './claude-models.js';
import { createClaudeMoveIn } from './claude-outside.js';
import { copyClaudeMemory, relocateClaudeConversations } from './claude-relocate.js';
import { readClaudeExitConfirm } from './claude-exit-menu.js';
import { claudeReplyDraft } from './claude-draft.js';
import { claudePaneScroll } from './claude-scroll.js';
import type { LaunchPlan, RuntimeDriver, StartupChoice } from './types.js';
import { t } from '../i18n/index.js';

export function buildClaudeResume(providerSessionId: string): LaunchPlan {
  if (!CLAUDE_SESSION_ID.test(providerSessionId)) {
    throw new Error('invalid Claude session id');
  }
  return { argv: ['claude', '--resume', providerSessionId], providerSessionId };
}

/**
 * Claude Code 2.1.294 forking a conversation (verified in an isolated tmux,
 * 2026-10-08, cli-version-alignment.md): `--resume <id> --fork-session`
 * takes `--session-id` for the new one, finds the old one from any cwd,
 * and writes a new transcript under the new cwd's project folder — a copy
 * of the old one's records (timestamps kept) followed by its own, written
 * from its first message on. The old one is left untouched, even while
 * its own CLI is still open.
 */
export function buildClaudeFork(fromProviderSessionId: string): LaunchPlan {
  if (!CLAUDE_SESSION_ID.test(fromProviderSessionId)) {
    throw new Error('invalid Claude session id');
  }
  const sessionId = randomUUID();
  return { argv: ['claude', '--resume', fromProviderSessionId, '--fork-session', '--session-id', sessionId], providerSessionId: sessionId };
}

/**
 * Claude Code's workspace-trust prompt, shown on the first launch in a
 * directory it hasn't been trusted in (seen 2026-09-25 in a fresh folder):
 * "Quick safety check: Is this a project you created or one you trust?"
 * over "No, exit" / "Yes, I trust this folder", cursor marked by "❯ ", Enter
 * confirms — with the cursor starting on No, exit, so a message typed into
 * it quits Claude. Older versions asked "Do you trust the files in this
 * folder?" over numbered "1. Yes, proceed" / "2. No, exit"; both are read.
 * A folder inside a git repository (a linked worktree) adds that trusting
 * it trusts the whole repository, and its yes reads "Yes, I trust this
 * folder and its repository" (2.1.346, seen 2026-12-13 on a delegate's
 * worktree, which stopped there unanswered). 2.1.358 asks only "Trust this
 * folder?" or, inside a repository, "Trust this repository?", each a line of
 * its own (a reply that says the words in a sentence is no prompt).
 * Captures: test/fixtures/launch-screens/claude/workspace_trust+*.
 */
export const claudeTrustPrompt: MenuSpec<StartupChoice> = {
  question: /Is this a project you created or one you trust\?|Do you trust the files in this folder\?|^ *Trust this (?:folder|repository)\? *$/m,
  options: [
    { choice: 'trust', labels: ['Yes, I trust this folder', 'Yes, I trust this folder and its repository', 'Yes, I trust this repository', 'Yes, proceed'] },
    { choice: 'decline', labels: ['No, exit'] },
  ],
  cursor: ['❯', '>'],
  hints: /confirm|cancel/i,
};

/**
 * Claude Code 2.1.296's launch permission modes (verified in an isolated
 * tmux, 2026-10-11, cli-version-alignment.md). `--permission-mode auto`
 * starts at the input box ("auto mode on"). bypassPermissions — like
 * --dangerously-skip-permissions — first shows "WARNING: Claude Code
 * running in Bypass Permissions mode" with the cursor on "No, exit": Enter
 * or Esc quits, and a message typed into it would too. The flag-level
 * setting skipDangerousModePermissionPrompt skips that screen for this one
 * launch without writing it to the account's settings (the user already
 * confirmed yolo in the app).
 */
export const CLAUDE_YOLO_SETTINGS = '{"skipDangerousModePermissionPrompt":true}';

export function claudePermissionArgs(mode: 'auto' | 'yolo'): string[] {
  return mode === 'auto'
    ? ['--permission-mode', 'auto']
    : ['--permission-mode', 'bypassPermissions', '--settings', CLAUDE_YOLO_SETTINGS];
}

/**
 * Claude Code 2.1.301's first-run theme picker (isolated HOME and
 * CLAUDE_CONFIG_DIR, 2026-10-16): "Let's get started." / "Choose the text
 * style that looks best with your terminal" over the themes, a sample diff
 * and "Syntax theme: … (ctrl+t to disable)" last. The user's to choose.
 * Capture: test/fixtures/launch-screens/claude/first_run_setup.*.
 */
export function readClaudeFirstRunSetup(paneText: string): boolean {
  const end = screenEnd(paneText, 24);
  return /^Syntax theme:/.test(end.at(-1) ?? '') && end.some((line) => /^Choose the text style that looks best with your terminal$/.test(line));
}

/**
 * Claude Code's sign-in menu, for an account with no credentials (the
 * usage probe's capture, 2.1.281, 2026-09-24): "Select login method:" over
 * "1. Claude account with subscription · …" / "2. Anthropic Console
 * account · …" / "3. 3rd-party platform · …", nothing below. The user's to
 * answer. Capture: test/fixtures/launch-screens/claude/sign_in.*.
 */
export function readClaudeSignIn(paneText: string): boolean {
  const end = screenEnd(paneText, 5);
  return /^(?:[❯>]\s*)?\d\.\s/.test(end.at(-1) ?? '')
    && end.some((line) => /^Select login method:$/.test(line))
    && end.some((line) => /^(?:[❯>]\s*)?1\.\s+Claude account with subscription\b/.test(line));
}

/**
 * Claude Code 2.1.314's question before loading a CLAUDE.md (or
 * .claude/rules) that imports files outside the working folder (seen
 * 2026-10-30, a project whose CLAUDE.md imports a shared one): "Allow
 * external CLAUDE.md file imports?" over "No, disable external imports" /
 * "Yes, allow external imports", cursor on No. Whether the CLI may read
 * those files is the user's to say, never answered for them.
 * Capture: test/fixtures/launch-screens/claude/external_imports+*.
 */
export const claudeExternalImportsPrompt: MenuSpec<'allow' | 'disallow'> = {
  question: /Allow external CLAUDE\.md file imports\?/,
  options: [
    { choice: 'disallow', labels: ['No, disable external imports'] },
    { choice: 'allow', labels: ['Yes, allow external imports'] },
  ],
  cursor: ['❯', '>'],
  hints: /confirm|cancel/i,
};

/** Claude Code's launch screens, in the order they are told apart (ADR 0046). */
export const claudeLaunchScreens: readonly LaunchScreenSpec[] = [
  {
    id: 'claude.workspace_trust', kind: 'workspace_trust', menu: claudeTrustPrompt,
    answers: { trust: 'menu', decline: 'menu' }, verified: '2.1.358',
  },
  {
    id: 'claude.external_imports', kind: 'external_imports', menu: claudeExternalImportsPrompt,
    answers: { disallow: 'menu', allow: 'menu' }, verified: '2.1.314',
  },
  { id: 'claude.sign_in', kind: 'sign_in', detect: readClaudeSignIn, verified: '2.1.332' },
  { id: 'claude.first_run_setup', kind: 'first_run_setup', detect: readClaudeFirstRunSetup, verified: '2.1.332' },
  // The yolo launch's warning, kept away by CLAUDE_YOLO_SETTINGS (2.1.296; still so on 2.1.332, where it would read as an unlisted menu); no capture.
  { id: 'claude.permission_warning', kind: 'permission_warning', verified: '2.1.332', avoidedBy: '--settings {"skipDangerousModePermissionPrompt":true}' },
];

export const claudeCodeRuntime: RuntimeDriver = {
  ...claudeAdapter,
  runtimeId: 'claude-code',
  provider: 'claude',
  label: RUNTIME_LABELS['claude-code'],
  nativeProfile: { configKey: 'claude', label: () => t('launch.native.claude'), defaultExecutable: 'claude' },
  accountHome: { conversationSubdir: 'projects' },
  // A native account means "whatever the CLI uses with no override".
  accountStatus: {
    probe: (account) => probeClaude(account),
    nativeUnsetEnv: ['CLAUDE_CONFIG_DIR'],
    readLoginExpiry: readClaudeLoginExpiry,
    login: claudeLoginProtocol,
  },
  processIdentity: { commands: ['claude'], wrappers: [] },
  launchName: true,
  launchScreens: claudeLaunchScreens,
  buildLaunch(_cwd, opts) {
    // Verified via `claude --help`: --session-id <uuid> pins the transcript
    // id at launch, so we never have to guess which file is "ours" even
    // with several Claude sessions starting at once. -n/--name is a
    // separate, purely cosmetic display name (prompt box / /resume picker).
    const sessionId = randomUUID();
    const argv = ['claude', '--session-id', sessionId];
    if (opts?.name) argv.push('-n', opts.name);
    return { argv, providerSessionId: sessionId };
  },
  buildResume: buildClaudeResume,
  // `claude --resume <id>` keeps appending to that session's own file.
  resume: { kind: 'in_place' },
  fork: { buildFork: buildClaudeFork },
  // Agent view lets ← on an empty prompt (or /bg) park the conversation as
  // a background job and show another agent in this pane instead. What the
  // app types then lands in that other agent, and no pane or state file
  // says which one is on screen (verified 2.1.283; the pid file's
  // parkedJobId stays set after returning). Off, the pane only ever shows
  // this conversation. Agent-tool subagents, background ones included, run
  // in-process and are unaffected.
  launchEnv: { CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' },
  // Claude Code 2.1.301 (isolated HOME and CLAUDE_CONFIG_DIR, 2026-10-16):
  // `claude doctor` reads "Auto-updates: disabled (set by env:
  // DISABLE_AUTOUPDATER)" with it and "enabled" without. It stops only the
  // background self-update of the shared install; `claude update` by hand
  // still works. (DISABLE_UPDATES would stop that too: not the app's call.)
  updateCheckOff: { env: { DISABLE_AUTOUPDATER: '1' } },
  // The verified idle reading (providers/claude.ts paneShowsIdle, 2.1.281
  // and 2.1.284 captures): the input box between its two rules, nothing
  // busy, no permission prompt. The trust prompt and the bypass-permissions
  // warning have no rule right above their "❯" line.
  readInputReady: (paneText) => claudeAdapter.paneShowsIdle!(paneText),
  buildExitPlan: () => ({ status: 'supported', kind: 'text', text: '/exit' }),
  // 2.1.309–2.1.310: /exit with background work running asks first (claude-exit-menu.ts).
  exitConfirm: { read: readClaudeExitConfirm, cancelKey: 'Escape' },
  // The app's stop button relies on the same key.
  interruptReply: 'Escape',
  identity: { kind: 'pinned_at_launch' },
  models: claudeModels,
  moveIn: createClaudeMoveIn(),
  // 2.1.312: its full-screen view scrolls with PageUp/PageDown (claude-scroll.ts).
  paneScroll: claudePaneScroll,
  // 2.1.312: the text block being written, above the input box (claude-draft.ts).
  replyDraft: claudeReplyDraft,
  // 2.1.314: what its input box holds, a send it took back, emptying it (claude-input-box.ts).
  inputBox: { read: readClaudeInputText, holdsCancelled: cancelledTextInBox, clearKeys: claudeClearInputKeys },
  nativeLocations: () => ({ home: NATIVE_PROVIDER_HOMES.claude, conversationRoot: PROVIDER_ROOTS.claude }),
  // Its projects/<folder name>/ renamed after a folder moved (claude-relocate.ts).
  relocateConversations: relocateClaudeConversations,
  copyMemory: copyClaudeMemory,
  permissionArgs: claudePermissionArgs,
  // Claude Code 2.1.318 (2026-11-07, cli-version-alignment.md): `--settings
  // <json>` adds its hooks to the account's own for this launch only.
  settingsFlag: '--settings',
  permissionConflicts: {
    always: ['--permission-mode', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions'],
    // yolo passes its own --settings.
    yoloOnly: ['--settings'],
  },
};
