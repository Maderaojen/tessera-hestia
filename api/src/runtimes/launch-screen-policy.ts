import type { LaunchScreenKind } from './launch-screen.js';
import { t, type MessageKey } from '../i18n/index.js';

// What each flow does about a CLI's launch screen (ADR 0046 決策 3), in
// one table: the screens are the drivers' catalogs (launch-screen.ts),
// the timing and the record each flow's own.
//   session        the user's own conversation, shown in the chat
//   first_message  a handoff's brief, a delegation's or branch line's
//                  instruction: nobody is at the terminal (ADR 0030)
//   resume         a resumed conversation, until it is confirmed

export type ScreenContext = 'session' | 'first_message' | 'resume';

export type ScreenAction =
  // Given on the user's behalf.
  | { do: 'answer'; choice: string }
  // The user's: shown (and told about) at once; nothing is typed.
  | { do: 'ask_user' }
  // Goes away by itself (a CLI that updated itself quits).
  | { do: 'wait' }
  // Left by its own key, which ends the CLI; the attempt fails.
  | { do: 'leave'; choice: string };

const ASK: ScreenAction = { do: 'ask_user' };

/**
 * `trustAllowed`: the user agreed to this folder being worked in (ADR 0015
 * 決策 4a), so its trust prompt may be answered for them.
 */
export function launchScreenAction(kind: LaunchScreenKind, context: ScreenContext, opts: { trustAllowed?: boolean } = {}): ScreenAction {
  switch (kind) {
    case 'workspace_trust':
      if (context === 'first_message' && opts.trustAllowed) return { do: 'answer', choice: 'trust' };
      return ASK;
    // Skipped where nobody is there to; the user's own conversation shows it with Skip.
    case 'update_prompt':
      return context === 'session' ? ASK : { do: 'answer', choice: 'skip' };
    case 'cli_updated':
      return { do: 'wait' };
    case 'resume_conflict':
      return context === 'resume' ? { do: 'leave', choice: 'leave' } : ASK;
    // External imports: whether the CLI may read files outside the folder is
    // the user's call. An unlisted menu: the app can't know what its options do.
    case 'external_imports':
    case 'sign_in':
    case 'first_run_setup':
    case 'folder_choice':
    case 'permission_warning':
    case 'unlisted_menu':
      return ASK;
  }
}

/** Whether nothing may be typed while it is up (all of them but the one the CLI has already quit from). */
export function screenBlocksInput(kind: LaunchScreenKind): boolean {
  return kind !== 'cli_updated';
}

const SCREEN_NAMES: Record<LaunchScreenKind, MessageKey> = {
  workspace_trust: 'launch.screen.workspaceTrust',
  update_prompt: 'launch.screen.updatePrompt',
  cli_updated: 'launch.screen.cliUpdated',
  resume_conflict: 'launch.screen.resumeConflict',
  sign_in: 'launch.screen.signIn',
  first_run_setup: 'launch.screen.firstRunSetup',
  folder_choice: 'launch.screen.folderChoice',
  permission_warning: 'launch.screen.permissionWarning',
  external_imports: 'launch.screen.externalImports',
  unlisted_menu: 'launch.screen.unlistedMenu',
};

/** The screen's name for the user, e.g. in "the CLI is waiting at its sign-in screen". */
export function screenName(kind: LaunchScreenKind): string {
  return t(SCREEN_NAMES[kind]);
}
