import { describe, expect, it } from 'vitest';
import { LAUNCH_SCREEN_KINDS } from '../src/runtimes/launch-screen.js';
import { launchScreenAction, screenBlocksInput, screenName, type ScreenContext } from '../src/runtimes/launch-screen-policy.js';

// What each flow does about each launch screen (ADR 0046 決策 3).

const CONTEXTS: ScreenContext[] = ['session', 'first_message', 'resume'];

describe('launchScreenAction', () => {
  it('has an answer for every screen in every flow, and a name for each screen', () => {
    for (const kind of LAUNCH_SCREEN_KINDS) {
      expect(screenName(kind), kind).not.toBe('');
      for (const context of CONTEXTS) expect(launchScreenAction(kind, context), `${kind} ${context}`).toBeTruthy();
    }
  });

  it('trusts a folder only where the user agreed to it', () => {
    expect(launchScreenAction('workspace_trust', 'first_message', { trustAllowed: true })).toEqual({ do: 'answer', choice: 'trust' });
    for (const context of ['session', 'resume'] as const) expect(launchScreenAction('workspace_trust', context, { trustAllowed: true })).toEqual({ do: 'ask_user' });
    expect(launchScreenAction('workspace_trust', 'first_message')).toEqual({ do: 'ask_user' });
  });

  it('skips an update where nobody is there to, and leaves it to the user in their own conversation', () => {
    for (const context of ['first_message', 'resume'] as const) expect(launchScreenAction('update_prompt', context)).toEqual({ do: 'answer', choice: 'skip' });
    expect(launchScreenAction('update_prompt', 'session')).toEqual({ do: 'ask_user' });
  });

  it('never answers sign-in, first-run setup, the folder menu, a permission warning, external imports or a menu no catalog lists', () => {
    for (const kind of ['sign_in', 'first_run_setup', 'folder_choice', 'permission_warning', 'external_imports', 'unlisted_menu'] as const) {
      for (const context of CONTEXTS) expect(launchScreenAction(kind, context), `${kind} ${context}`).toEqual({ do: 'ask_user' });
    }
  });

  it('leaves the conflict screen only on a resume, and waits out a CLI that updated itself', () => {
    expect(launchScreenAction('resume_conflict', 'resume')).toEqual({ do: 'leave', choice: 'leave' });
    expect(launchScreenAction('resume_conflict', 'first_message')).toEqual({ do: 'ask_user' });
    for (const context of CONTEXTS) expect(launchScreenAction('cli_updated', context)).toEqual({ do: 'wait' });
    expect(screenBlocksInput('cli_updated')).toBe(false);
    expect(screenBlocksInput('sign_in')).toBe(true);
  });
});
