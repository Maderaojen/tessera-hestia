import type { RuntimeId } from './runtimes.js';

// The screens a CLI may show between its launch and its input box (ADR
// 0046): each driver's catalog lists its own (runtimes/launch-screen.ts).
// Kinds are only ever added; a client shows one it doesn't know by a
// generic name.
export const LAUNCH_SCREEN_KINDS = [
  'workspace_trust',
  'update_prompt',
  'cli_updated',
  'resume_conflict',
  'sign_in',
  'first_run_setup',
  'folder_choice',
  'permission_warning',
  'external_imports',
  // A menu no catalog lists, read by its shape (runtimes/unlisted-menu.ts).
  'unlisted_menu',
] as const;
export type LaunchScreenKind = typeof LAUNCH_SCREEN_KINDS[number];

/**
 * A launch screen on a session's pane that nothing may be typed into:
 * sends are held back until it is gone. `screenId` is the catalog entry
 * (`<runtime>.<kind>`); `choices` the answers the app can give it
 * (POST /sessions/:id/startup-prompt), in screen order: none means it is
 * the user's to answer in the terminal. Both absent from backends before
 * ADR 0046, which only ever sent `workspace_trust` (answered trust/decline).
 * An `unlisted_menu`'s choices are the CLI's own option labels, and
 * `question` the CLI's own words above them, both shown as they are.
 */
export type StartupPromptState = { kind: LaunchScreenKind; screenId?: string; choices?: string[]; question?: string; runtimeId?: RuntimeId };
