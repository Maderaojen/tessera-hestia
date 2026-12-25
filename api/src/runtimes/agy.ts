import { statSync } from 'node:fs';
import path from 'node:path';
import { HOME } from '../config.js';
import { UUID_SHAPE } from '../records/ids.js';
import { agyAdapter, agyConversationsRoot } from '../providers/agy.js';
import { verifyAgyDatabase } from '../providers/agy-sqlite.js';
import { agyPaneIdle } from '../providers/agy-pane.js';
import { inspectProcess, openFilesIn } from './process-evidence.js';
import { RUNTIME_LABELS } from '../contract/runtimes.js';
import { screenEnd, type LaunchScreenSpec } from './launch-screen.js';
import type { MenuSpec } from './startup-prompt-menu.js';
import { AGY_UPDATE_CHECK_OFF_ENV, agyModels } from './agy-models.js';
import { openHereOnly } from './move-in.js';
import { probeAgy } from '../account-readers/agy.js';
import type { IdentityObservation, RuntimeDriver, StartupChoice } from './types.js';

/**
 * Agy's workspace-trust prompt, shown on the first launch in a directory
 * not yet in its trustedWorkspaces (1.2.10 verified in an isolated tmux,
 * 2026-09-25): "Do you trust the contents of this project?" over a two-item
 * menu "Yes, I trust this folder" / "No, exit", cursor marked by "> ",
 * Enter confirms. The menu wraps around. 1.2.12 (seen live 2026-09-27)
 * also draws its right-aligned status bar under the key hints.
 * Captures: test/fixtures/launch-screens/agy/workspace_trust+*.
 */
export const agyTrustPrompt: MenuSpec<StartupChoice> = {
  question: /Do you trust the contents of this project\?/,
  options: [
    { choice: 'trust', labels: ['Yes, I trust this folder'] },
    { choice: 'decline', labels: ['No, exit'] },
  ],
  cursor: ['>'],
  hints: /navigate|confirm/i,
};

/**
 * Agy 1.3.3's sign-in menu, with no token in its HOME (a copy of the
 * binary, isolated HOME, 2026-10-16): "You are currently not signed in." /
 * "Select login method:" over "1. Google OAuth" / "2. Use a Google Cloud
 * project", "↑/↓ Navigate · enter Select" last. The user's to answer.
 * Capture: test/fixtures/launch-screens/agy/sign_in.*.
 */
export function readAgySignIn(paneText: string): boolean {
  const end = screenEnd(paneText, 6);
  return /^↑\/↓ Navigate · enter Select$/.test(end.at(-1) ?? '') && end.some((line) => /^Select login method:$/.test(line));
}

/**
 * Agy 1.3.3's first-run setup once signed in (same, 2026-10-16): "Welcome
 * to Antigravity CLI!" / "Choose your color scheme:" over the schemes and a
 * preview box, "[Next]" and "↑/↓ Navigate · enter Confirm" last, its
 * status bar right-aligned below. 1.5.3 adds a data-use page after it
 * (below). Both the user's to answer.
 * Capture: test/fixtures/launch-screens/agy/first_run_setup.*.
 */
export function readAgyFirstRunSetup(paneText: string): boolean {
  const end = screenEnd(paneText, 40);
  const theme = /^↑\/↓ Navigate · enter Confirm$/.test(end.at(-1) ?? '') && /^\[Next\]$/.test(end.at(-2) ?? '')
    && end.some((line) => line.startsWith('Choose your color scheme:'));
  // Its second page (1.5.3, same setup, 2026-11-13): "Terms of Service &
  // Data Use" over a checkbox "> [x] Yes, I agree to help improve
  // Antigravity CLI …" and "[Previous]  [Done]"; the hint ends "enter
  // Toggle" on the box, "enter Confirm" on a button (drawn ">  Done").
  const dataUse = /^↑\/↓ Navigate · enter (?:Toggle|Confirm)$/.test(end.at(-1) ?? '') && /^(?:>\s+Previous|\[Previous\])\s+(?:>\s+Done|\[Done\])$/.test(end.at(-2) ?? '')
    && end.some((line) => line === 'Terms of Service & Data Use');
  return theme || dataUse;
}

/** Agy's launch screens, in the order they are told apart (ADR 0046). */
export const agyLaunchScreens: readonly LaunchScreenSpec[] = [
  {
    id: 'agy.workspace_trust', kind: 'workspace_trust', menu: agyTrustPrompt,
    answers: { trust: 'menu', decline: 'menu' }, verified: '1.5.20',
  },
  { id: 'agy.sign_in', kind: 'sign_in', detect: readAgySignIn, verified: '1.5.20' },
  { id: 'agy.first_run_setup', kind: 'first_run_setup', detect: readAgyFirstRunSetup, verified: '1.5.3' },
];

/**
 * Agy's input box, ready for a message: not busy, not a menu, no
 * completion list open (providers/agy-pane.ts, 1.5.3; 1.2.12 and 1.3.3
 * captures read the same). Its box stays drawn while it works, so the
 * footer tells the two apart.
 */
export const readAgyInputReady = agyPaneIdle;

/**
 * Called with the foreground Agy PID belonging to one tmux pane. A currently
 * open conversation DB fd is positive provenance; directory order is not.
 * Agy 1.2.9 opens this fd after a prompt or /clear, then closes it after an
 * idle period. A missed observation remains pending until another proof.
 * Agy 1.2.12 also briefly opens an old, unrelated conversation's DB while
 * its workspace-trust prompt is up (seen 2026-09-27: one from another
 * folder, created weeks earlier), so a DB created before `notBefore` (the
 * segment's start) is never this launch's conversation.
 */
export async function observeAgySession(input: { pid: number; conversationRoot?: string; notBefore?: string; expected?: string }): Promise<IdentityObservation> {
  const root = agyConversationsRoot(input.conversationRoot);
  const inspection = await inspectProcess(input.pid, (view) => {
    // Agy's self-updater renames the running binary to agy.<stamp>.old.
    const exe = view.exe ? path.basename(view.exe).replace(/ \(deleted\)$/, '') : '';
    if (view.comm !== 'agy' || !/^agy(?:\.\d+\.old)?$/.test(exe)) return { kind: 'not_agy' } as const;
    const ids = [...new Set(openFilesIn(view.openFiles, root).flatMap((target) => {
      const id = path.basename(target).replace(/\.db$/, '');
      return UUID_SHAPE.test(id) && target === path.join(root, `${id}.db`) ? [id] : [];
    }))];
    if (ids.length !== 1) return { kind: 'candidates', count: ids.length } as const;
    // Verified while the process is fenced, so a restart cannot slip in.
    const file = path.join(root, `${ids[0]}.db`);
    return { kind: 'one', id: ids[0]!, verified: verifyAgyDatabase(file, ids[0]!) === 'verified', bornAt: birthTime(file) } as const;
  });
  if (inspection.status === 'unavailable') return { status: 'pending', reason: 'agy_process_not_available' };
  if (inspection.status === 'changed') return { status: 'ambiguous', reason: 'process_changed_during_observation' };
  const found = inspection.value;
  if (found.kind === 'not_agy') return { status: 'pending', reason: 'foreground_process_is_not_agy' };
  if (found.kind === 'candidates') {
    return found.count === 0
      ? { status: 'pending', reason: 'conversation_db_not_open' }
      : { status: 'ambiguous', reason: 'multiple_open_conversation_dbs' };
  }
  if (!found.verified) return { status: 'ambiguous', reason: 'conflicting_db_metadata' };
  // A resume reopens the conversation it names, born long before this
  // launch (1.5.3: `agy --conversation=<id>` holds that very file open from
  // its start, trust prompt included); only that one may predate it.
  if (input.expected && found.id.toLowerCase() === input.expected.toLowerCase()) {
    return { status: 'resolved', providerSessionId: found.id, evidence: 'process_fd_and_db_metadata' };
  }
  const notBefore = input.notBefore ? Date.parse(input.notBefore) : NaN;
  // 1s of slack for filesystem timestamp granularity.
  if (found.bornAt !== null && Number.isFinite(notBefore) && found.bornAt < notBefore - 1000) {
    return { status: 'pending', reason: 'open_conversation_db_predates_launch' };
  }
  return { status: 'resolved', providerSessionId: found.id, evidence: 'process_fd_and_db_metadata' };
}

// A file's creation time in ms, or null where the filesystem doesn't record it.
function birthTime(file: string): number | null {
  try {
    const born = statSync(file).birthtimeMs;
    return born > 0 ? born : null;
  } catch {
    return null;
  }
}

export const agyRuntime: RuntimeDriver = {
  ...agyAdapter,
  runtimeId: 'agy',
  provider: 'gemini',
  label: RUNTIME_LABELS.agy,
  nativeProfile: { configKey: 'agy', label: 'Gemini · Agy', defaultExecutable: 'agy' },
  // An account in a home of its own is a HOME of its own: Agy keeps its
  // conversations under `$HOME/.gemini` (an account source runs it with its
  // own HOME; verified with Agy 1.5.23, 2026-12-03).
  accountHome: { conversationSubdir: path.join('.gemini', 'antigravity-cli', 'conversations') },
  // `agy -p /usage --output-format json` (1.5.3), account-readers/agy.ts.
  accountStatus: { probe: (account) => probeAgy(account) },
  processIdentity: { commands: ['agy'], wrappers: [] },
  buildLaunch() { return { argv: ['agy'], providerSessionId: null }; },
  // `agy --conversation=<id>` (1.5.3, isolated tmux, 2026-11-13) reopens
  // that very database (same file) with its history drawn, and appends the
  // next turns to it; no trust prompt in a trusted folder. Its first new
  // turn adds a "System Message" step (101), which the reader skips.
  buildResume(providerSessionId) {
    return { argv: ['agy', `--conversation=${providerSessionId}`], providerSessionId };
  },
  resume: { kind: 'in_place' },
  // A pane of it outside Hestia: a new session in its folder only (external-tmux/).
  moveIn: openHereOnly('resume_unsupported'),
  buildExitPlan: () => ({ status: 'supported', kind: 'text', text: '/exit' }),
  // Esc mid-reply stops it within half a second ("⎿  Interrupted · What
  // should Antigravity CLI do instead?") and Agy stays at its box; Ctrl-C
  // does the same, but at rest it arms "press ctrl+c again to exit" (1.5.3,
  // isolated tmux, 2026-11-13). With text in the box Esc does nothing.
  interruptReply: 'Escape',
  identity: {
    kind: 'observed_after_start',
    observe: ({ pid, profile, startedAt, expected }) => observeAgySession({ pid, conversationRoot: profile.conversationRoot, notBefore: startedAt, expected }),
    // `agy --conversation=<id>` in an untrusted folder holds it behind the trust prompt (1.5.3).
    holdsBeforeLaunchScreens: true,
  },
  launchScreens: agyLaunchScreens,
  // Agy 1.3.3 (a copy of the binary, isolated HOME, --log-file, 2026-10-16):
  // its updater checks at every start and replaces its own binary in the
  // background ("Spawned background update process"; the copy became 1.4.0
  // with "Update successful, restart CLI to use"). With this set to `true`
  // it logs "Auto-update disabled via environment variable
  // AGY_CLI_DISABLE_AUTO_UPDATE" and leaves the binary alone; set to `1` it
  // still updated.
  updateCheckOff: { env: AGY_UPDATE_CHECK_OFF_ENV },
  readInputReady: readAgyInputReady,
  models: agyModels,
  // Agy 1.3.2 (`agy --help`, started in an isolated tmux 2026-10-11): yolo
  // is --dangerously-skip-permissions, which shows no screen of its own
  // (only the usual workspace-trust prompt). It has no "decide for me"
  // mode, so auto is unsupported.
  permissionArgs: (mode) => (mode === 'yolo' ? ['--dangerously-skip-permissions'] : null),
  permissionConflicts: { always: ['--dangerously-skip-permissions'] },
  // A message ending in `@a.ts` opens the file list once its matches load,
  // and the Enter picks the file instead of sending; with a space after it,
  // it goes (1.5.3, typed, 2026-11-09).
  closesTrailingMention: true,
  nativeLocations: () => ({ home: path.join(HOME, '.gemini'), conversationRoot: path.join(HOME, '.gemini', 'antigravity-cli', 'conversations') }),
};
